import { describe, expect, it } from 'vitest';
import type { ProductWorkLink } from '../../../src/product/core/domain/types.js';
import { FakeRequestHolds } from '../../../src/product/core/ports/__fakes__/FakeRequestHolds.js';
import { ProductOwnerHolds } from '../../../src/product/core/requests/owner-holds.js';

const customerId = 'c-1';

function link(workItemId: string, requestId: string): ProductWorkLink {
  return {
    requestId,
    workItemId,
    customerId,
    productId: 'p-1',
    projectId: 'proj-1',
    areaIds: [],
    linkedAt: '2026-12-21T10:00:00.000Z',
    by: 'owner',
    version: 1,
  };
}

describe('ProductOwnerHolds', () => {
  it('answers a hold for every member of a held request, by work item', async () => {
    const links = new Map([
      ['w-1', link('w-1', 'w-1')],
      ['w-2', link('w-2', 'w-1')],
      ['w-3', link('w-3', 'w-3')],
    ]);
    const holds = new FakeRequestHolds();
    await holds.hold({
      customerId,
      requestId: 'w-1',
      opId: 'op',
      heldBy: 'owner',
      heldAt: new Date('2026-12-21T11:00:00Z'),
      note: null,
    });
    const owner = new ProductOwnerHolds(
      { getAreas: (_c, id) => Promise.resolve(links.get(id) ?? null) },
      holds,
    );
    const held = await owner.heldOf(customerId, ['w-2', 'w-3', 'w-9', 'w-1']);
    expect([...held.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual(['w-1', 'w-2']);
    expect(held.get('w-2')).toEqual({
      workItemId: 'w-2',
      requestId: 'w-1',
      heldBy: 'owner',
      heldAt: '2026-12-21T11:00:00.000Z',
    });
    expect((await owner.heldOf('other', ['w-1'])).size).toBe(0);
  });
});
