import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import type { WorkItemEdits } from '../../src/work-tracking/core/ports/WorkItemEdits.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';

export interface WorkItemEditsHarness {
  readonly port: WorkItemEdits;
  workItem(customerId: string): Promise<{ id: string; updatedAt: string }>;
  startDelivery(customerId: string, workItemId: string): Promise<void>;
  read(customerId: string, workItemId: string): Promise<unknown>;
}

export function describeWorkItemEditsContract(
  name: string,
  factory: () => WorkItemEditsHarness,
): void {
  describe(`WorkItemEdits contract — ${name}`, () => {
    it('changes the named fields and keeps the others', async () => {
      const h = factory();
      const customer = randomUUID();
      const item = await h.workItem(customer);
      expect(await h.port.underDelivery(customer, item.id, EVERYONE)).toEqual([]);
      const edited = await h.port.edit(
        customer,
        item.id,
        { title: 'Planned', guidance: '1. Build it.' },
        item.updatedAt,
        EVERYONE,
      );
      expect(edited.id).toBe(item.id);
      expect(edited.updatedAt).not.toBe(item.updatedAt);
      expect(await h.read(customer, item.id)).toMatchObject({
        title: 'Planned',
        guidance: '1. Build it.',
        description: 'What it needs.',
      });
    });

    it('refuses an older version, another customer and a started delivery', async () => {
      const h = factory();
      const customer = randomUUID();
      const item = await h.workItem(customer);
      const edit = (who: string, updatedAt: string) =>
        h.port.edit(who, item.id, { title: 'Planned' }, updatedAt, EVERYONE);
      await expect(edit(customer, '2020-01-01T00:00:00.000Z')).rejects.toMatchObject({
        refusal: 'STALE',
      });
      await expect(edit(randomUUID(), item.updatedAt)).rejects.toMatchObject({
        refusal: 'NOT_FOUND',
      });
      await h.startDelivery(customer, item.id);
      expect(await h.port.underDelivery(customer, item.id, EVERYONE)).toHaveLength(1);
      await expect(edit(customer, item.updatedAt)).rejects.toMatchObject({
        refusal: 'DELIVERY_STARTED',
      });
      expect(await h.read(customer, item.id)).toMatchObject({ title: 'A request' });
    });
  });
}
