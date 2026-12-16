// The history of what `next_to_run` and `unblock_cr` did, in memory, kept to what Postgres keeps
// (`PrismaActionHistory`): one claim per key, a settle only of a `pending` entry, newest first,
// at most 200 at once. Two entries written in one millisecond keep the order they were written in.

import { randomUUID } from 'node:crypto';
import {
  ActionClaimedError,
  type ClaimWrite,
  type HistoryEntry,
  type HistoryNext,
  type HistoryOutcome,
  type HistoryService,
  type HistoryWrite,
  type IActionHistory,
} from '../ActionHistory.port.js';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export class FakeActionHistory implements IActionHistory {
  // Every entry, in the order written.
  readonly entries: Mutable<HistoryEntry>[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  private write(
    write: HistoryWrite,
    outcome: HistoryOutcome,
    claimKey: string | null,
  ): HistoryEntry {
    const entry: Mutable<HistoryEntry> = {
      id: randomUUID(),
      customerId: write.customerId,
      changeRequestId: write.changeRequestId,
      service: write.service,
      mode: write.mode,
      action: write.action,
      outcome,
      reason: write.reason,
      by: write.by,
      at: this.now(),
      claimKey,
      stepKey: write.stepKey ?? null,
      fingerprint: write.fingerprint ?? null,
      detail: structuredClone({ ...write.detail }),
      next: null,
    };
    this.entries.push(entry);
    return structuredClone(entry);
  }

  // The check and the write run with no await between them: of two claims at once, one wins.
  async claim(write: ClaimWrite): Promise<HistoryEntry> {
    if (this.entries.some((e) => e.claimKey === write.claimKey)) {
      throw new ActionClaimedError(write.claimKey);
    }
    return this.write(write, 'pending', write.claimKey);
  }

  async record(
    write: HistoryWrite & { readonly outcome: Exclude<HistoryOutcome, 'pending'> },
  ): Promise<HistoryEntry> {
    return this.write(write, write.outcome, null);
  }

  async settle(
    id: string,
    outcome: Exclude<HistoryOutcome, 'pending'>,
    reason: string | null,
  ): Promise<boolean> {
    const entry = this.entries.find((e) => e.id === id);
    if (entry?.outcome !== 'pending') return false;
    entry.outcome = outcome;
    entry.reason = reason;
    return true;
  }

  async noteNext(
    changeRequestId: string,
    service: HistoryService,
    next: HistoryNext,
  ): Promise<void> {
    const latest = this.newestFirst()
      .filter((e) => e.changeRequestId === changeRequestId && e.service === service)
      .find((e) => e.next === null);
    if (latest) latest.next = next;
  }

  async of(
    changeRequestId: string,
    options: { readonly limit?: number } = {},
  ): Promise<HistoryEntry[]> {
    const limit = Math.min(Math.max(Math.trunc(options.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
    return this.newestFirst()
      .filter((e) => e.changeRequestId === changeRequestId)
      .slice(0, limit)
      .map((e) => structuredClone(e));
  }

  async unnoted(customerId: string, service: HistoryService): Promise<HistoryEntry[]> {
    const seen = new Set<string>();
    const latest: HistoryEntry[] = [];
    for (const e of this.newestFirst()) {
      if (e.customerId !== customerId || e.service !== service) continue;
      if (e.mode !== 'act' || e.outcome !== 'done' || e.next !== null) continue;
      if (seen.has(e.changeRequestId)) continue;
      seen.add(e.changeRequestId);
      latest.push(structuredClone(e));
    }
    return latest.slice(0, MAX_LIMIT);
  }

  private newestFirst(): Mutable<HistoryEntry>[] {
    return [...this.entries.entries()]
      .toSorted(([i, a], [j, b]) => b.at.getTime() - a.at.getTime() || j - i)
      .map(([, e]) => e);
  }
}
