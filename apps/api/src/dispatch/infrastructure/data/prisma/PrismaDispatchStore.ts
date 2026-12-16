// The Dispatcher's store in Postgres, schema `dispatch`
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c and 8), and what overlapping work
// waiting adds to it (_plans/functional-areas/functional-area-hierarchy.md, Phase 5): the
// permissions, the merges seen and the Dispatcher's own pauses. Its switch is the registry's
// `dispatcher.acts` since settings-registry 6.1 (`acts.ts`), written here with its action.

import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import { readRedoTarget } from '@rogo/api-schemas';
import { z } from 'zod';
import { DISPATCH_ACTS } from '../../../../platform/core/domain/settings/dispatcher.js';
import type { SettingChange } from '../../../../platform/core/domain/settings/setting.js';
import {
  resetOverrideInTx,
  setOverrideInTx,
} from '../../../../platform/infrastructure/data/prisma/PrismaSettingOverrides.js';
import type { DispatcherPauseFact } from '../../../../shared/core/ports/DispatcherPauses.port.js';
import { validateJudgementSave } from '../../../core/facts/judgement-save.js';
import type {
  ActionWrite,
  IDispatchStore,
  JudgementCountOptions,
  JudgementSaveOptions,
  JudgementWrite,
  PermissionWrite,
  StoredAction,
  StoredDispatcherPause,
  StoredJudgement,
  StoredMergeSeen,
  StoredPermission,
} from '../../../core/ports/DispatchStore.port.js';
import { readActs } from './acts.js';

const verdictSchema = z.enum(['affects', 'unaffected', 'unsure', 'failed', 'no_model']);
// `resume_interrupted`: history only — the former rule 3's resume of an interrupted park (01,
// Decision 8), read from old rows, never written now; `release` and `redo`: the stop point's acts
// (_plans/mvp-rework/10-cr-orchestration.md).
const kindSchema = z.enum([
  'shadow_release',
  'shadow_comparison',
  'start',
  'switched_on',
  'switched_off',
  'pause',
  'resume',
  'resume_interrupted',
  'release',
  'redo',
]);
const outcomeSchema = z.enum(['done', 'refused', 'failed', 'pending']);

// Writes that replace a live row (one live permission per pair, one live pause per change
// request: partial unique indexes; one switch override per customer: a unique index) take a transaction-scoped advisory lock on what they replace
// first, so two at once run one after the other instead of the second failing on the index.
async function lockFor(tx: Prisma.TransactionClient, key: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
}

function judgementOf(row: {
  id: string;
  customerId: string;
  changeRequestId: string;
  sinceSha: string;
  headSha: string;
  sourceVersion?: string | null;
  verdict: string;
  reason: string | null;
  redo: string | null;
  note: string | null;
  askId: string | null;
  attempts: number;
  createdAt: Date;
}): StoredJudgement {
  return {
    id: row.id,
    customerId: row.customerId,
    changeRequestId: row.changeRequestId,
    sinceKey: row.sinceSha,
    headSha: row.headSha,
    ...(row.sourceVersion == null ? {} : { sourceVersion: row.sourceVersion }),
    verdict: verdictSchema.parse(row.verdict),
    reason: row.reason,
    // A row written before the design split names `design`: read as the high-level design.
    redo: row.redo === null ? null : readRedoTarget(row.redo),
    note: row.note,
    askId: row.askId,
    attempts: row.attempts,
    createdAt: row.createdAt,
  };
}

function actionOf(row: {
  id: string;
  customerId: string;
  kind: string;
  changeRequestId: string | null;
  workItemId: string | null;
  outcome: string;
  reason: string | null;
  by: string | null;
  at: Date;
  parkEventId: string | null;
  stepKey: string | null;
}): StoredAction {
  return { ...row, kind: kindSchema.parse(row.kind), outcome: outcomeSchema.parse(row.outcome) };
}

export interface PrismaDispatchStoreOptions {
  // Told after a switch committed (6.1): the settings reader's cached overrides are dropped, so
  // the settings page reads the new value at once in this process.
  readonly overridesWritten?: () => void;
}

export class PrismaDispatchStore implements IDispatchStore {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly options: PrismaDispatchStoreOptions = {},
  ) {}

  async acts(customerId: string): Promise<boolean> {
    return readActs(this.prisma, customerId);
  }

  // One transaction (settings-registry 6.1; the old `dispatch.settings` row is gone since 6.1b):
  // 1. a transaction-scoped advisory lock on the customer's switch, so two switches of one
  //    customer at once run one after the other;
  // 2. the `dispatcher.acts` override at the customer's scope, with its history row;
  // 3. the action: on every boolean call, a repeat included; on a reset only when an override was
  //    removed.
  async setActs(
    customerId: string,
    acts: boolean | null,
    by: string,
  ): Promise<SettingChange | null> {
    const scope = { level: 'customer', id: customerId } as const;
    const change = await this.prisma.$transaction(async (tx) => {
      await lockFor(tx, `setting:${DISPATCH_ACTS.key}:customer:${customerId}`);
      if (acts === null) {
        const reset = await resetOverrideInTx(tx, DISPATCH_ACTS.key, scope, by);
        if (reset !== null) {
          await tx.dispatchAction.create({
            data: { customerId, kind: 'switched_off', outcome: 'done', by },
          });
        }
        return reset;
      }
      const set = await setOverrideInTx(tx, DISPATCH_ACTS.key, scope, acts, by);
      await tx.dispatchAction.create({
        data: { customerId, kind: acts ? 'switched_on' : 'switched_off', outcome: 'done', by },
      });
      return set;
    });
    this.options.overridesWritten?.();
    return change;
  }

  async judgementsOf(changeRequestIds: readonly string[]): Promise<StoredJudgement[]> {
    if (changeRequestIds.length === 0) return [];
    const rows = await this.prisma.dispatchJudgement.findMany({
      where: { changeRequestId: { in: [...changeRequestIds] } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => judgementOf(row));
  }

  async saveJudgement(
    write: JudgementWrite,
    options: JudgementSaveOptions = {},
  ): Promise<StoredJudgement> {
    validateJudgementSave(options);
    const db = (options.transaction ?? this.prisma) as Prisma.TransactionClient;
    const data = {
      customerId: write.customerId,
      verdict: write.verdict,
      reason: write.reason,
      redo: write.redo,
      note: write.note,
      askId: write.askId,
      sourceVersion: write.sourceVersion ?? null,
      // A private DB fence distinguishes source-aware writes from older binaries that
      // update advice without knowing about sourceVersion. Never expose it as CR facts.
      ...(write.sourceVersion === undefined ? {} : { sourceWriteNonce: randomUUID() }),
    };
    const row = await db.dispatchJudgement.upsert({
      where: {
        changeRequestId_sinceSha_headSha: {
          changeRequestId: write.changeRequestId,
          sinceSha: write.sinceKey,
          headSha: write.headSha,
        },
      },
      create: {
        ...data,
        changeRequestId: write.changeRequestId,
        sinceSha: write.sinceKey,
        headSha: write.headSha,
        ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
        ...(options.now === undefined ? {} : { createdAt: options.now }),
      },
      update: {
        ...data,
        attempts: options.attempts ?? { increment: 1 },
        createdAt: options.now ?? new Date(),
      },
    });
    return judgementOf(row);
  }

  async judgedSince(
    customerId: string,
    since: Date,
    options: JudgementCountOptions = {},
  ): Promise<number> {
    const db = (options.transaction ?? this.prisma) as Prisma.TransactionClient;
    return db.dispatchJudgement.count({
      where: {
        customerId,
        verdict: { not: 'no_model' },
        createdAt: { gte: since },
        ...(options.legacyOnly ? { sourceVersion: null } : {}),
      },
    });
  }

  async dismissals(customerId: string): Promise<Set<string>> {
    const rows = await this.prisma.dispatchDismissal.findMany({
      where: { customerId },
      select: { findingKey: true },
    });
    return new Set(rows.map((row) => row.findingKey));
  }

  async dismiss(customerId: string, findingKey: string, by: string): Promise<void> {
    await this.prisma.dispatchDismissal.upsert({
      where: { customerId_findingKey: { customerId, findingKey } },
      create: { customerId, findingKey, by },
      update: {},
    });
  }

  async recordAction(write: ActionWrite): Promise<StoredAction> {
    const { detail, ...row } = write;
    return actionOf(
      await this.prisma.dispatchAction.create({
        data: {
          ...row,
          ...(detail === undefined ? {} : { detail: detail as Prisma.InputJsonObject }),
        },
      }),
    );
  }

  async actionsSince(customerId: string, since: Date): Promise<StoredAction[]> {
    const rows = await this.prisma.dispatchAction.findMany({
      // The Dispatcher's own kinds only: the table also holds `next_to_run` / `unblock_cr`
      // history entries (`PrismaActionHistory`), which are not its acts.
      where: { customerId, at: { gte: since }, kind: { in: kindSchema.options } },
      orderBy: { at: 'desc' },
    });
    return rows.map((row) => actionOf(row));
  }

  // ── what a person allowed ───────────────────────────────────────────────

  async permissionsOf(customerId: string): Promise<StoredPermission[]> {
    return await this.prisma.dispatchPermission.findMany({
      where: { customerId, revokedAt: null },
      orderBy: [{ grantedAt: 'asc' }, { id: 'asc' }],
    });
  }

  // The live one for the pair is revoked by the new grant's author and the new one created, in
  // one transaction; a concurrent grant for the pair waits, then revokes this one in turn.
  async grantPermission(write: PermissionWrite): Promise<StoredPermission> {
    const { earlierChangeRequestId, laterChangeRequestId } = write;
    return await this.prisma.$transaction(async (tx) => {
      await lockFor(tx, `dispatch-permission:${earlierChangeRequestId}:${laterChangeRequestId}`);
      await tx.dispatchPermission.updateMany({
        where: { earlierChangeRequestId, laterChangeRequestId, revokedAt: null },
        data: { revokedBy: write.grantedBy, revokedAt: new Date() },
      });
      return await tx.dispatchPermission.create({
        data: {
          ...write,
          declaredAtGrant: [...write.declaredAtGrant],
          earlierDeclaredAtGrant: [...write.earlierDeclaredAtGrant],
          metAtGrant: [...write.metAtGrant],
        },
      });
    });
  }

  async revokePermission(customerId: string, id: string, by: string): Promise<boolean> {
    const { count } = await this.prisma.dispatchPermission.updateMany({
      where: { id, customerId, revokedAt: null },
      data: { revokedBy: by, revokedAt: new Date() },
    });
    return count > 0;
  }

  // ── what landed ─────────────────────────────────────────────────────────

  async mergesSeen(customerId: string): Promise<StoredMergeSeen[]> {
    return await this.prisma.dispatchMergeSeen.findMany({
      where: { customerId },
      orderBy: [{ seenAt: 'asc' }, { changeRequestId: 'asc' }],
    });
  }

  async recordMergeSeen(write: Omit<StoredMergeSeen, 'seenAt'>): Promise<void> {
    // ON CONFLICT DO NOTHING: the first sighting stands.
    await this.prisma.dispatchMergeSeen.createMany({ data: [write], skipDuplicates: true });
  }

  // ── what it paused ──────────────────────────────────────────────────────

  // The live Dispatcher pauses among these change requests (`IDispatcherPauses`, 5.3).
  async liveOf(
    changeRequestIds: readonly string[],
  ): Promise<ReadonlyMap<string, DispatcherPauseFact>> {
    if (changeRequestIds.length === 0) return new Map();
    const rows = await this.prisma.dispatchPause.findMany({
      where: { changeRequestId: { in: [...changeRequestIds] }, resumedAt: null },
    });
    return new Map(
      rows.map((row) => [
        row.changeRequestId,
        { changeRequestId: row.changeRequestId, waitsFor: row.waitsFor, pausedAt: row.pausedAt },
      ]),
    );
  }

  async dispatcherPauses(customerId: string): Promise<StoredDispatcherPause[]> {
    const rows = await this.prisma.dispatchPause.findMany({
      where: { customerId, resumedAt: null },
      orderBy: [{ pausedAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      changeRequestId: row.changeRequestId,
      customerId: row.customerId,
      waitsFor: row.waitsFor,
      pausedAt: row.pausedAt,
      resumedAt: row.resumedAt,
    }));
  }

  // A change request already paused by it keeps its pause and when it began; what it waits for
  // becomes this write's.
  async recordDispatcherPause(
    write: Omit<StoredDispatcherPause, 'pausedAt' | 'resumedAt'>,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await lockFor(tx, `dispatch-pause:${write.changeRequestId}`);
      const { count } = await tx.dispatchPause.updateMany({
        where: { changeRequestId: write.changeRequestId, resumedAt: null },
        data: { waitsFor: [...write.waitsFor] },
      });
      if (count > 0) return;
      await tx.dispatchPause.create({ data: { ...write, waitsFor: [...write.waitsFor] } });
    });
  }

  async recordDispatcherResume(changeRequestId: string): Promise<void> {
    await this.prisma.dispatchPause.updateMany({
      where: { changeRequestId, resumedAt: null },
      data: { resumedAt: new Date() },
    });
  }
}
