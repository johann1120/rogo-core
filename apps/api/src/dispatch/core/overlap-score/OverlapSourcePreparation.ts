// Legacy semantic hashes are prepared by the source owner, only in the worker. Cursors
// spread bounded work across customers and CRs; immutable metadata remains authoritative.

import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { DispatchFacts } from '../facts/facts.js';

export interface OverlapSourcePreparationDeps {
  customers(): Promise<string[]>;
  facts(customerId: string, viewer: Viewer): Promise<DispatchFacts>;
  prepare(changeRequestId: string): Promise<void>;
  invalidate(customerId: string): void;
  enqueue(facts: DispatchFacts): Promise<number>;
  maxPerPass: number;
  warn?: (message: string, fields: Record<string, unknown>) => void;
}

export class OverlapSourcePreparation {
  private lastCustomer: string | undefined;
  private readonly lastCr = new Map<string, string>();
  private running = false;

  constructor(private readonly deps: OverlapSourcePreparationDeps) {
    if (!Number.isSafeInteger(deps.maxPerPass) || deps.maxPerPass < 1)
      throw new RangeError('Overlap source preparation limit must be positive');
  }

  async pass(viewer: Viewer): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      return await this.prepareNext(viewer);
    } finally {
      this.running = false;
    }
  }

  private async prepareNext(viewer: Viewer): Promise<number> {
    const customers = [...new Set(await this.deps.customers())].toSorted((a, b) =>
      a.localeCompare(b),
    );
    for (const customerId of this.lastCr.keys())
      if (!customers.includes(customerId)) this.lastCr.delete(customerId);
    const customerId = after(customers, this.lastCustomer)[0];
    if (customerId === undefined) return 0;
    this.lastCustomer = customerId;
    const facts = await this.deps.facts(customerId, viewer);
    const missing = [
      ...new Map(
        [...facts.changeRequests, ...facts.unmerged]
          .filter(
            (cr) =>
              cr.overlapSources == null || cr.overlapIdentity?.sourceVersion === 'unavailable',
          )
          .map((cr) => [cr.ref.id, cr]),
      ).keys(),
    ].toSorted((a, b) => a.localeCompare(b));
    const selected = after(missing, this.lastCr.get(customerId)).slice(0, this.deps.maxPerPass);
    for (const id of selected) {
      // Advance even when unavailable/broken, so the first bad legacy source cannot starve
      // later CRs. A restart merely repeats the source owner's idempotent preparation.
      this.lastCr.set(customerId, id);
      try {
        await this.deps.prepare(id);
      } catch (error: unknown) {
        if (this.deps.warn === undefined) throw error;
        this.deps.warn('dispatch.score.source_prepare_failed', { changeRequestId: id, err: error });
      }
    }
    if (selected.length > 0) this.deps.invalidate(customerId);
    const current = selected.length === 0 ? facts : await this.deps.facts(customerId, viewer);
    await this.deps.enqueue(current);
    return selected.length;
  }
}

function after(ids: readonly string[], previous?: string): string[] {
  if (previous === undefined) return [...ids];
  const next = ids.findIndex((id) => id.localeCompare(previous) > 0);
  return next === -1 ? [...ids] : [...ids.slice(next), ...ids.slice(0, next)];
}
