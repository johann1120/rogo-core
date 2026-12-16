// `BenchRunStore` in memory, for specs: the same rules as `PrismaBenchRunStore` — one row per
// idempotency key, a finished row never changes, owned ids kept once each.

import type { BenchRunStatus } from '../../framework/ports.js';
import type { BenchRunPatch, BenchRunRow, BenchRunStore, NewBenchRun } from '../bench-runs.js';

export class InMemoryBenchRunStore implements BenchRunStore {
  readonly rows = new Map<string, BenchRunRow>();
  private seq = 0;

  constructor(private readonly now: () => Date = () => new Date()) {}

  insert(row: NewBenchRun): Promise<{ row: BenchRunRow; created: boolean }> {
    const existing = [...this.rows.values()].find((r) => r.idempotencyKey === row.idempotencyKey);
    if (existing !== undefined) return Promise.resolve({ row: { ...existing }, created: false });
    this.seq += 1;
    const created: BenchRunRow = {
      ...row,
      status: 'queued',
      verdict: null,
      decidedBy: null,
      reason: null,
      comparisonKey: null,
      referenceRunId: null,
      reportJson: null,
      reportMarkdown: null,
      crIds: [],
      intakeIds: [],
      pid: null,
      // Ordered by insertion even within one millisecond.
      createdAt: new Date(this.now().getTime() + this.seq).toISOString(),
      startedAt: null,
      finishedAt: null,
    };
    this.rows.set(row.id, created);
    return Promise.resolve({ row: { ...created }, created: true });
  }

  get(id: string): Promise<BenchRunRow | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : { ...row });
  }

  list(filter: { limit: number; status?: BenchRunStatus }): Promise<BenchRunRow[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => filter.status === undefined || row.status === filter.status)
        .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, filter.limit)
        .map((row) => ({ ...row })),
    );
  }

  open(stack: string): Promise<BenchRunRow[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.stack === stack && ['queued', 'running'].includes(row.status))
        .toSorted((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((row) => ({ ...row })),
    );
  }

  update(
    id: string,
    patch: BenchRunPatch,
    when: readonly BenchRunStatus[] = ['queued', 'running'],
  ): Promise<BenchRunRow | null> {
    const row = this.rows.get(id);
    if (row === undefined) return Promise.resolve(null);
    if (when.includes(row.status)) this.rows.set(id, { ...row, ...patch });
    return this.get(id);
  }

  addOwned(id: string, owned: { crId?: string; intakeId?: string }): Promise<void> {
    const row = this.rows.get(id);
    if (row === undefined) return Promise.resolve();
    const { crId, intakeId } = owned;
    this.rows.set(id, {
      ...row,
      crIds: crId === undefined || row.crIds.includes(crId) ? row.crIds : [...row.crIds, crId],
      intakeIds:
        intakeId === undefined || row.intakeIds.includes(intakeId)
          ? row.intakeIds
          : [...row.intakeIds, intakeId],
    });
    return Promise.resolve();
  }
}
