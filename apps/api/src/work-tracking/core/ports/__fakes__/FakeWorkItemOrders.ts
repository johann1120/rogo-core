// The published comes-after edges in memory: one edge per pair, its note replaced when written
// again, and a cycle refused as the work items service refuses it.

import type { RecordedActor } from '../../../../shared/core/domain/actor.js';
import { ChainRefusedError } from '../../work-items/errors.js';
import type { WorkItemOrders } from '../WorkItemOrders.port.js';

export interface FakeOrderEdge {
  customerId: string;
  later: string;
  earlier: string;
  note: string | null;
}

export class FakeWorkItemOrders implements WorkItemOrders {
  readonly edges: FakeOrderEdge[] = [];

  // Whether `from` already comes after `to`, through the customer's edges.
  private reaches(customerId: string, from: string, to: string): boolean {
    const seen = new Set<string>();
    const next = [from];
    while (next.length > 0) {
      const at = next.pop() ?? '';
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      for (const e of this.edges)
        if (e.customerId === customerId && e.later === at) next.push(e.earlier);
    }
    return false;
  }

  remove(customerId: string, later: string, earlier: string) {
    const index = this.edges.findIndex(
      (edge) => edge.customerId === customerId && edge.later === later && edge.earlier === earlier,
    );
    if (index !== -1) this.edges.splice(index, 1);
    return Promise.resolve();
  }
  put(
    customerId: string,
    later: string,
    earlier: string,
    note: string | null,
    _by: RecordedActor,
  ): Promise<void> {
    const kept = this.edges.find(
      (e) => e.customerId === customerId && e.later === later && e.earlier === earlier,
    );
    if (kept !== undefined) {
      kept.note = note;
      return Promise.resolve();
    }
    if (later === earlier || this.reaches(customerId, earlier, later)) {
      return Promise.reject(
        new ChainRefusedError('ORDER_CYCLE', `${later} after ${earlier} would close a cycle.`),
      );
    }
    this.edges.push({ customerId, later, earlier, note });
    return Promise.resolve();
  }
}
