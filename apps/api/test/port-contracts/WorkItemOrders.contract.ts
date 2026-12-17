// The published comes-after port's contract (_plans/plans-in-rogo-work-units.md, 5.3), run against
// the fake and the work items service: an edge written twice is one edge carrying its newest note,
// and an edge that would close a cycle is refused.

import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { WorkItemOrders } from '../../src/work-tracking/core/ports/WorkItemOrders.port.js';

export interface WorkItemOrdersHarness {
  readonly port: WorkItemOrders;
  // A work item of the customer that takes an order.
  workItem(customerId: string): Promise<string>;
  edges(customerId: string): Promise<{ later: string; earlier: string; note: string | null }[]>;
}

const BY = { kind: 'person', sub: 'ada@example.com' } as const;

export function describeWorkItemOrdersContract(
  name: string,
  factory: () => WorkItemOrdersHarness,
): void {
  describe(`WorkItemOrders contract — ${name}`, () => {
    it('writes an edge once, keeping its newest note', async () => {
      const h = factory();
      const customer = randomUUID();
      const [a, b] = [await h.workItem(customer), await h.workItem(customer)];
      await h.port.put(customer, b, a, 'needs the table', BY);
      await h.port.put(customer, b, a, 'needs the table and its batch', BY);
      expect(await h.edges(customer)).toEqual([
        { later: b, earlier: a, note: 'needs the table and its batch' },
      ]);
    });

    it('removes an edge idempotently', async () => {
      const h = factory();
      const customer = randomUUID();
      const a = await h.workItem(customer),
        b = await h.workItem(customer);
      await h.port.put(customer, b, a, null, BY);
      await h.port.remove(customer, b, a);
      await h.port.remove(customer, b, a);
      expect(await h.edges(customer)).toEqual([]);
    });
    it('refuses an edge that closes a cycle, writing nothing', async () => {
      const h = factory();
      const customer = randomUUID();
      const [a, b, c] = [
        await h.workItem(customer),
        await h.workItem(customer),
        await h.workItem(customer),
      ];
      await h.port.put(customer, b, a, null, BY);
      await h.port.put(customer, c, b, null, BY);
      await expect(h.port.put(customer, a, c, null, BY)).rejects.toMatchObject({
        refusal: 'ORDER_CYCLE',
      });
      expect(await h.edges(customer)).toHaveLength(2);
    });
  });
}
