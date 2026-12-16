// The history of what `next_to_run` and `unblock_cr` did for a change request, in Postgres
// (_plans/dispatcher-keeps-work-moving.md 2.1): rows of `dispatch.actions` whose `kind` is the
// service, so the Dispatcher's own readers (`PrismaDispatchStore`, its kinds only) never see one.
// A claim's key is unique among the rows that have one — `actions_one_claim_per_key`, a partial
// unique index in migration 20261106090000_dispatch_action_history — so of two claims of one key,
// however close, Postgres lets one in and refuses the other.

import type { Prisma, PrismaClient } from '@prisma/client';
import { truncate } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import {
  ActionClaimedError,
  type ClaimWrite,
  type HistoryEntry,
  type HistoryNext,
  type HistoryOutcome,
  type HistoryService,
  type HistoryWrite,
  type IActionHistory,
} from '../../../core/ports/ActionHistory.port.js';

const serviceSchema = z.enum(['next_to_run', 'unblock_cr']);
const modeSchema = z.enum(['read', 'act']);
const outcomeSchema = z.enum(['done', 'refused', 'failed', 'pending', 'suggested', 'none']);
const nextSchema = z.enum(['moved', 'same']);

// `reason` is VARCHAR(600): a longer one is cut, never refused.
const REASON_MAX = 600;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// A unique violation (Prisma's P2002). On a history row the one unique index that can refuse it is
// `actions_one_claim_per_key`: the id is a fresh uuid.
function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
  );
}

function reasonOf(reason: string | null): string | null {
  return reason === null ? null : truncate(reason, REASON_MAX);
}

function entryOf(row: {
  id: string;
  customerId: string;
  changeRequestId: string | null;
  kind: string;
  mode: string | null;
  action: string | null;
  outcome: string;
  reason: string | null;
  by: string | null;
  at: Date;
  claimKey: string | null;
  stepKey: string | null;
  fingerprint: string | null;
  detail: Prisma.JsonValue;
  next: string | null;
}): HistoryEntry {
  const detail =
    typeof row.detail === 'object' && row.detail !== null && !Array.isArray(row.detail)
      ? (row.detail as Record<string, unknown>)
      : {};
  return {
    id: row.id,
    customerId: row.customerId,
    // A history row always names its change request (`actions_history_whole`).
    changeRequestId: row.changeRequestId ?? '',
    service: serviceSchema.parse(row.kind),
    mode: modeSchema.parse(row.mode),
    action: row.action ?? '',
    outcome: outcomeSchema.parse(row.outcome),
    reason: row.reason,
    by: row.by ?? '',
    at: row.at,
    claimKey: row.claimKey,
    stepKey: row.stepKey,
    fingerprint: row.fingerprint,
    detail,
    next: row.next === null ? null : nextSchema.parse(row.next),
  };
}

function dataOf(
  write: HistoryWrite,
  outcome: HistoryOutcome,
  claimKey: string | null,
): Prisma.DispatchActionUncheckedCreateInput {
  return {
    customerId: write.customerId,
    changeRequestId: write.changeRequestId,
    kind: write.service,
    mode: write.mode,
    action: write.action,
    outcome,
    reason: reasonOf(write.reason),
    by: write.by,
    claimKey,
    stepKey: write.stepKey ?? null,
    fingerprint: write.fingerprint ?? null,
    detail: (write.detail ?? {}) as Prisma.InputJsonObject,
  };
}

export class PrismaActionHistory implements IActionHistory {
  constructor(private readonly prisma: PrismaClient) {}

  async claim(write: ClaimWrite): Promise<HistoryEntry> {
    try {
      return entryOf(
        await this.prisma.dispatchAction.create({
          data: dataOf(write, 'pending', write.claimKey),
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) throw new ActionClaimedError(write.claimKey);
      throw error;
    }
  }

  async record(
    write: HistoryWrite & { readonly outcome: Exclude<HistoryOutcome, 'pending'> },
  ): Promise<HistoryEntry> {
    return entryOf(
      await this.prisma.dispatchAction.create({ data: dataOf(write, write.outcome, null) }),
    );
  }

  async settle(
    id: string,
    outcome: Exclude<HistoryOutcome, 'pending'>,
    reason: string | null,
  ): Promise<boolean> {
    // Conditional on `pending` in the one statement: of two settles, one changes the row.
    const settled = await this.prisma.dispatchAction.updateMany({
      where: { id, kind: { in: serviceSchema.options }, outcome: 'pending' },
      data: { outcome, reason: reasonOf(reason) },
    });
    return settled.count === 1;
  }

  async noteNext(
    changeRequestId: string,
    service: HistoryService,
    next: HistoryNext,
  ): Promise<void> {
    // One statement: the newest unnoted entry is chosen and marked together.
    await this.prisma.$executeRaw`
      UPDATE "dispatch"."actions" SET "next" = ${next}
      WHERE "id" = (
        SELECT "id" FROM "dispatch"."actions"
        WHERE "change_request_id" = ${changeRequestId}::uuid
          AND "kind" = ${service}
          AND "next" IS NULL
        ORDER BY "at" DESC, "id" DESC
        LIMIT 1
      )`;
  }

  async of(
    changeRequestId: string,
    options: { readonly limit?: number } = {},
  ): Promise<HistoryEntry[]> {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
    const rows = await this.prisma.dispatchAction.findMany({
      where: { changeRequestId, kind: { in: serviceSchema.options } },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map((row) => entryOf(row));
  }

  async unnoted(customerId: string, service: HistoryService): Promise<HistoryEntry[]> {
    // Per change request, the newest act-mode `done` entry that has no `next` yet.
    const latest = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM (
        SELECT DISTINCT ON ("change_request_id") "id", "at"
        FROM "dispatch"."actions"
        WHERE "customer_id" = ${customerId}::uuid
          AND "kind" = ${service}
          AND "mode" = 'act'
          AND "outcome" = 'done'
          AND "next" IS NULL
        ORDER BY "change_request_id", "at" DESC, "id" DESC
      ) AS latest
      ORDER BY "at" DESC, "id" DESC
      LIMIT ${MAX_LIMIT}`;
    if (latest.length === 0) return [];
    const rows = await this.prisma.dispatchAction.findMany({
      where: { id: { in: latest.map((row) => row.id) } },
      orderBy: [{ at: 'desc' }, { id: 'desc' }],
    });
    return rows.map((row) => entryOf(row));
  }
}
