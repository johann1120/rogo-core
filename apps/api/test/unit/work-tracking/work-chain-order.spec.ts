// The rules of the chain (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a, "The
// rules"), pure: no cycle over the customer's whole graph (change requests, work items, and the
// edge from a change request to its work item), nothing after itself, and no order on an
// Initiative. Customers and drafts are the service's checks, proved over HTTP
// (`work-items-chain.int.spec.ts`); the stores' use of these rules by the
// `WorkItemChangeRequests` contract.

import { describe, expect, it } from 'vitest';

import { ChainRefusedError } from '../../../src/work-tracking/core/work-items/errors.js';
import {
  checkNoCycle,
  checkTakesOrder,
  closesCycle,
  type OrderEdge,
  type OrderGraph,
  orderSourceOf,
} from '../../../src/work-tracking/core/work-items/order.js';

// A graph from its parts; every work item named in a link or an order is one of the customer's.
function graph(parts: {
  crAfter?: [later: string, earlier: string][];
  itemAfter?: [later: string, earlier: string][];
  links?: [changeRequestId: string, workItemId: string][];
  items?: string[];
}): OrderGraph {
  const links = (parts.links ?? []).map(([changeRequestId, workItemId]) => ({
    changeRequestId,
    workItemId,
  }));
  const workItemOrder = (parts.itemAfter ?? []).map(([workItemId, afterWorkItemId]) => ({
    workItemId,
    afterWorkItemId,
  }));
  const items = new Set([
    ...(parts.items ?? []),
    ...links.map((l) => l.workItemId),
    ...workItemOrder.flatMap((r) => [r.workItemId, r.afterWorkItemId]),
  ]);
  return {
    changeRequestOrder: (parts.crAfter ?? []).map(([changeRequestId, afterId]) => ({
      changeRequestId,
      afterId,
    })),
    workItemOrder,
    links,
    workItemIds: [...items],
  };
}

const crAfter = (changeRequestId: string, afterId: string): OrderEdge => ({
  kind: 'change_request',
  changeRequestId,
  afterId,
});

const itemAfter = (workItemId: string, afterWorkItemId: string): OrderEdge => ({
  kind: 'work_item',
  workItemId,
  afterWorkItemId,
});

function refusalOf(run: () => void): string {
  try {
    run();
  } catch (error) {
    if (error instanceof ChainRefusedError) return error.refusal;
    throw error;
  }
  throw new Error('expected the rule to refuse');
}

describe('closesCycle', () => {
  it('refuses a change request after itself, and a work item after itself', () => {
    expect(closesCycle(graph({}), crAfter('a', 'a'))).toBe(true);
    expect(closesCycle(graph({ items: ['A'] }), itemAfter('A', 'A'))).toBe(true);
  });

  it('refuses a cycle between two change requests, direct or through a third', () => {
    const g = graph({
      links: [
        ['a', 'A'],
        ['b', 'B'],
        ['c', 'C'],
      ],
      crAfter: [
        ['b', 'a'],
        ['c', 'b'],
      ],
    });
    expect(closesCycle(g, crAfter('a', 'b'))).toBe(true);
    expect(closesCycle(g, crAfter('a', 'c'))).toBe(true);
  });

  it('refuses a cycle through two work items and a work item order', () => {
    // B comes after A: B's first change requests wait on all of A's. A change request of A
    // after one of B would wait on itself.
    const g = graph({
      links: [
        ['a', 'A'],
        ['b', 'B'],
      ],
      itemAfter: [['B', 'A']],
    });
    expect(closesCycle(g, crAfter('a', 'b'))).toBe(true);
    // And the other way: the change request order first, then the work item order.
    const h = graph({
      links: [
        ['a', 'A'],
        ['b', 'B'],
      ],
      crAfter: [['a', 'b']],
    });
    expect(closesCycle(h, itemAfter('B', 'A'))).toBe(true);
  });

  it('refuses a cycle through a later change request of a work item, not only its first', () => {
    // b2 comes after b1 inside B, so only b1 inherits B's order; b2 still waits on A through b1.
    const g = graph({
      links: [
        ['a', 'A'],
        ['b1', 'B'],
        ['b2', 'B'],
      ],
      crAfter: [['b2', 'b1']],
      itemAfter: [['B', 'A']],
    });
    expect(closesCycle(g, crAfter('a', 'b2'))).toBe(true);
  });

  it('refuses a cycle of two work items that have no change request yet', () => {
    const g = graph({ itemAfter: [['B', 'A']] });
    expect(closesCycle(g, itemAfter('A', 'B'))).toBe(true);
    // Through a third.
    const h = graph({
      itemAfter: [
        ['B', 'A'],
        ['C', 'B'],
      ],
    });
    expect(closesCycle(h, itemAfter('A', 'C'))).toBe(true);
  });

  it('accepts an order across work items that goes one way', () => {
    const g = graph({
      links: [
        ['a', 'A'],
        ['b', 'B'],
        ['b2', 'B'],
        ['c', 'C'],
      ],
      itemAfter: [['B', 'A']],
      crAfter: [['b2', 'b']],
    });
    // A change request of B after one of A: the same way the work item order already goes.
    expect(closesCycle(g, crAfter('b', 'a'))).toBe(false);
    // One of C after one of B, and C after B.
    expect(closesCycle(g, crAfter('c', 'b2'))).toBe(false);
    expect(closesCycle(g, itemAfter('C', 'B'))).toBe(false);
    // Two work items that point at each other's change requests crosswise make no cycle.
    const h = graph({
      links: [
        ['a1', 'A'],
        ['a2', 'A'],
        ['b1', 'B'],
        ['b2', 'B'],
      ],
      crAfter: [['a2', 'b1']],
    });
    expect(closesCycle(h, crAfter('b2', 'a1'))).toBe(false);
  });

  it('reads an order row whose ends have no work item', () => {
    const g = graph({ crAfter: [['y', 'x']] });
    expect(closesCycle(g, crAfter('z', 'y'))).toBe(false);
    expect(closesCycle(g, crAfter('x', 'y'))).toBe(true);
  });
});

describe('checkNoCycle', () => {
  it('throws ORDER_CYCLE for a row that closes one, and nothing for one that does not', () => {
    const g = graph({ itemAfter: [['B', 'A']] });
    expect(
      refusalOf(() => {
        checkNoCycle(g, itemAfter('A', 'B'));
      }),
    ).toBe('ORDER_CYCLE');
    expect(
      refusalOf(() => {
        checkNoCycle(g, crAfter('x', 'x'));
      }),
    ).toBe('ORDER_CYCLE');
    expect(() => {
      checkNoCycle(g, itemAfter('C', 'B'));
    }).not.toThrow();
  });
});

describe('checkTakesOrder', () => {
  it('refuses an Initiative NOT_A_SOURCE: its work is its Epics', () => {
    expect(
      refusalOf(() => {
        checkTakesOrder('initiative');
      }),
    ).toBe('NOT_A_SOURCE');
  });

  it.each(['epic', 'request', 'bug', 'tech_debt'] as const)('takes an order on %s', (kind) => {
    expect(() => {
      checkTakesOrder(kind);
    }).not.toThrow();
  });
});

describe('orderSourceOf', () => {
  it("is 'plan' for change request intake, 'manual' for anything else", () => {
    expect(orderSourceOf('cr-intake')).toBe('plan');
    expect(orderSourceOf('manual')).toBe('manual');
    expect(orderSourceOf('spec')).toBe('manual');
  });
});
