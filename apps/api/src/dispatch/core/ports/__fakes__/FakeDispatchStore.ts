// The Dispatcher's store in memory, kept to what Postgres keeps: one judgement per change
// request, basis and head; one dismissal per key; the switch's changes logged with it; one live
// permission per ordered pair; the first sighting of each merge; one live pause per change
// request.

import { randomUUID } from 'node:crypto';
import type { SettingChange } from '../../../../platform/core/domain/settings/setting.js';
import { canonicalJson } from '../../../../shared/core/domain/content-digest.js';
import { FakePublicationTransaction } from '../../../../shared/core/ports/__fakes__/FakePublicationTransaction.js';
import { validateJudgementSave } from '../../facts/judgement-save.js';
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
} from '../DispatchStore.port.js';

export interface FakeDispatchStoreOptions {
  // Told of every switch, after the map is written: what it returns is `setActs`'s answer (the
  // override's change, or null). Without it, `setActs` answers null.
  readonly onActs?: (
    customerId: string,
    acts: boolean | null,
    by: string,
  ) => Promise<SettingChange | null>;
}

function judgementKey(
  row: Pick<StoredJudgement, 'changeRequestId' | 'sinceKey' | 'headSha'>,
): string {
  return canonicalJson([row.changeRequestId, row.sinceKey, row.headSha]);
}

export class FakeDispatchStore implements IDispatchStore {
  private readonly pendingJudgements = new WeakMap<
    FakePublicationTransaction,
    { row: StoredJudgement; pending: () => boolean }[]
  >();
  readonly settings = new Map<string, boolean>();
  readonly judgements: StoredJudgement[] = [];
  readonly dismissed = new Map<string, Set<string>>();
  readonly actions: StoredAction[] = [];
  // Every permission ever granted, revoked ones included.
  readonly permissions: StoredPermission[] = [];
  readonly merges: StoredMergeSeen[] = [];
  // Every pause ever recorded, resumed ones included.
  readonly pauses: StoredDispatcherPause[] = [];

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly options: FakeDispatchStoreOptions = {},
  ) {}

  async acts(customerId: string): Promise<boolean> {
    return this.settings.get(customerId) ?? false;
  }

  // As Postgres keeps it (settings-registry 6.1): the switch and its action together; a reset
  // (`null`) removes it and logs `switched_off` only when there was one. The override and its
  // history are `onActs`'s (the integration harness writes them to the fake overrides).
  async setActs(
    customerId: string,
    acts: boolean | null,
    by: string,
  ): Promise<SettingChange | null> {
    const had = this.settings.has(customerId);
    if (acts === null) this.settings.delete(customerId);
    else this.settings.set(customerId, acts);
    const change = (await this.options.onActs?.(customerId, acts, by)) ?? null;
    if (acts !== null || had) {
      await this.recordAction({
        customerId,
        kind: acts === true ? 'switched_on' : 'switched_off',
        changeRequestId: null,
        workItemId: null,
        outcome: 'done',
        reason: null,
        by,
      });
    }
    return change;
  }

  async judgementsOf(changeRequestIds: readonly string[]): Promise<StoredJudgement[]> {
    return this.judgements
      .filter((j) => changeRequestIds.includes(j.changeRequestId))
      .map((j) => structuredClone(j));
  }

  async saveJudgement(
    write: JudgementWrite,
    options: JudgementSaveOptions = {},
  ): Promise<StoredJudgement> {
    validateJudgementSave(options);
    const existing = this.judgementRows(options.transaction).find(
      (j) =>
        j.changeRequestId === write.changeRequestId &&
        j.sinceKey === write.sinceKey &&
        j.headSha === write.headSha,
    );
    // Mirrors the database's mixed-version write fence: legacy writers cannot replace
    // advice already accepted for a selected source version.
    if (existing?.sourceVersion !== undefined && write.sourceVersion === undefined)
      return structuredClone(existing);
    const stored: StoredJudgement = {
      ...write,
      id: existing?.id ?? randomUUID(),
      attempts: options.attempts ?? (existing?.attempts ?? 0) + 1,
      createdAt: options.now === undefined ? new Date() : new Date(options.now),
    };
    const commit = () => {
      const at = this.judgements.findIndex((row) => judgementKey(row) === judgementKey(stored));
      const committed = at === -1 ? undefined : this.judgements.at(at);
      if (write.sourceVersion === undefined && committed?.sourceVersion !== undefined) return;
      if (at === -1) this.judgements.push(stored);
      else this.judgements.splice(at, 1, stored);
    };
    if (options.transaction instanceof FakePublicationTransaction) {
      const pending = options.transaction.onCommit(commit);
      const rows = this.pendingJudgements.get(options.transaction) ?? [];
      rows.push({ row: stored, pending });
      this.pendingJudgements.set(options.transaction, rows);
    } else commit();
    return structuredClone(stored);
  }

  async judgedSince(
    customerId: string,
    since: Date,
    options: JudgementCountOptions = {},
  ): Promise<number> {
    return this.judgementRows(options.transaction).filter(
      (j) =>
        j.customerId === customerId &&
        j.verdict !== 'no_model' &&
        j.createdAt.getTime() >= since.getTime() &&
        (!options.legacyOnly || j.sourceVersion === undefined),
    ).length;
  }

  private judgementRows(transaction: unknown): StoredJudgement[] {
    if (!(transaction instanceof FakePublicationTransaction)) return this.judgements;
    const rows = new Map(this.judgements.map((row) => [judgementKey(row), row]));
    for (const pending of this.pendingJudgements.get(transaction) ?? [])
      if (pending.pending()) rows.set(judgementKey(pending.row), pending.row);
    return [...rows.values()];
  }

  async dismissals(customerId: string): Promise<Set<string>> {
    return new Set(this.dismissed.get(customerId));
  }

  async dismiss(customerId: string, findingKey: string, _by: string): Promise<void> {
    const keys = this.dismissed.get(customerId) ?? new Set<string>();
    keys.add(findingKey);
    this.dismissed.set(customerId, keys);
  }

  // A write names no park: only an old `resume_interrupted` row did, and nothing writes one now.
  async recordAction(write: ActionWrite): Promise<StoredAction> {
    const stored: StoredAction = {
      ...write,
      parkEventId: null,
      stepKey: null,
      id: randomUUID(),
      at: new Date(),
    };
    this.actions.push(stored);
    return structuredClone(stored);
  }

  // Newest first; two in the same millisecond, the later written first.
  async actionsSince(customerId: string, since: Date): Promise<StoredAction[]> {
    return [...this.actions.entries()]
      .filter(([, a]) => a.customerId === customerId && a.at.getTime() >= since.getTime())
      .toSorted(([i, a], [j, b]) => b.at.getTime() - a.at.getTime() || j - i)
      .map(([, a]) => structuredClone(a));
  }

  // ── permissions ───────────────────────────────────────────────────────────

  async permissionsOf(customerId: string): Promise<StoredPermission[]> {
    return this.permissions
      .filter((p) => p.customerId === customerId && p.revokedAt === null)
      .toSorted((a, b) => a.grantedAt.getTime() - b.grantedAt.getTime())
      .map((p) => structuredClone(p));
  }

  // The live one for the same ordered pair is revoked by the new grant's author; the new grant
  // is a row of its own. The database refuses a pair of one change request with itself.
  async grantPermission(write: PermissionWrite): Promise<StoredPermission> {
    if (write.earlierChangeRequestId === write.laterChangeRequestId) {
      throw new Error('A permission pairs two different change requests');
    }
    const now = this.now();
    for (const live of this.permissions) {
      if (
        live.revokedAt === null &&
        live.customerId === write.customerId &&
        live.earlierChangeRequestId === write.earlierChangeRequestId &&
        live.laterChangeRequestId === write.laterChangeRequestId
      ) {
        live.revokedBy = write.grantedBy;
        live.revokedAt = now;
      }
    }
    const stored: StoredPermission = {
      ...write,
      declaredAtGrant: [...write.declaredAtGrant],
      earlierDeclaredAtGrant: [...write.earlierDeclaredAtGrant],
      metAtGrant: [...write.metAtGrant],
      id: randomUUID(),
      grantedAt: now,
      revokedBy: null,
      revokedAt: null,
    };
    this.permissions.push(stored);
    return structuredClone(stored);
  }

  async revokePermission(customerId: string, id: string, by: string): Promise<boolean> {
    const live = this.permissions.find(
      (p) => p.id === id && p.customerId === customerId && p.revokedAt === null,
    );
    if (live === undefined) return false;
    live.revokedBy = by;
    live.revokedAt = this.now();
    return true;
  }

  // ── merges seen ───────────────────────────────────────────────────────────

  async mergesSeen(customerId: string): Promise<StoredMergeSeen[]> {
    return this.merges
      .filter((m) => m.customerId === customerId)
      .toSorted((a, b) => a.seenAt.getTime() - b.seenAt.getTime())
      .map((m) => structuredClone(m));
  }

  // The first sighting stands: a second one for the same change request changes nothing.
  async recordMergeSeen(write: Omit<StoredMergeSeen, 'seenAt'>): Promise<void> {
    if (this.merges.some((m) => m.changeRequestId === write.changeRequestId)) return;
    this.merges.push({ ...write, seenAt: this.now() });
  }

  // ── the Dispatcher's pauses ───────────────────────────────────────────────

  async dispatcherPauses(customerId: string): Promise<StoredDispatcherPause[]> {
    return this.pauses
      .filter((p) => p.customerId === customerId && p.resumedAt === null)
      .toSorted((a, b) => a.pausedAt.getTime() - b.pausedAt.getTime())
      .map((p) => structuredClone(p));
  }

  // A live pause of the same change request keeps its time and takes the new list it waits for.
  async recordDispatcherPause(
    write: Omit<StoredDispatcherPause, 'pausedAt' | 'resumedAt'>,
  ): Promise<void> {
    const live = this.pauses.find(
      (p) => p.changeRequestId === write.changeRequestId && p.resumedAt === null,
    );
    if (live !== undefined) {
      live.waitsFor = [...write.waitsFor];
      return;
    }
    this.pauses.push({
      ...write,
      waitsFor: [...write.waitsFor],
      pausedAt: this.now(),
      resumedAt: null,
    });
  }

  async recordDispatcherResume(changeRequestId: string): Promise<void> {
    const live = this.pauses.find(
      (p) => p.changeRequestId === changeRequestId && p.resumedAt === null,
    );
    if (live !== undefined) live.resumedAt = this.now();
  }
}
