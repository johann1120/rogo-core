import type { InFlightDone, InFlightItem } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { InFlightItems } from '../../src/dispatch/core/ports/InFlightItems.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
export function describeInFlightItemsContract(
  name: string,
  create: () => {
    port: InFlightItems;
    seed(customer: string, done: InFlightDone, items: InFlightItem[]): void;
  },
) {
  describe(`${name} InFlightItems contract`, () => {
    it('keeps customer and Done windows separate, including distinct empty windows', async () => {
      const h = create();
      const row: InFlightItem = {
        type: 'work_item_ready',
        id: 'wi',
        number: 9,
        displayNumber: 'RQ-9',
        title: 'Ready',
        state: 'yours',
        workItemId: 'wi',
        since: '2026-11-01T00:00:00Z',
        href: '/work-items?item=RQ-9',
      };
      h.seed('a', '7d', [row]);
      expect(await h.port.of('a', { done: '7d' }, EVERYONE)).toEqual([row]);
      expect(await h.port.of('b', { done: '7d' }, EVERYONE)).toEqual([]);
      expect(await h.port.of('a', { done: '30d' }, EVERYONE)).toEqual([]);
    });
    it('does not expose mutable cache contents to a caller', async () => {
      const h = create();
      h.seed('a', 'today', []);
      const rows = await h.port.of('a', { done: 'today' }, EVERYONE);
      rows.length = 3;
      expect(await h.port.of('a', { done: 'today' }, EVERYONE)).toEqual([]);
    });
  });
}
