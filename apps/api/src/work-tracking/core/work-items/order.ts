// The rules of the chain (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a). Pure, over
// what a store holds, the shape of `links.ts`: the fake and the Prisma store read the customer's
// graph inside their transaction and ask these whether a row may be written.
//
// - A change request can come after any change request of the same customer, in any work item
//   and repository; a work item after any work item of the same customer.
// - Only a draft gains or loses something it comes after: once started, its order is history.
//   (Checked by the service against the CR workflow's summaries, before the transaction.)
// - An Initiative takes no order: its work is its Epics.
// - No cycle, over the customer's whole graph (`closesCycle`).

import type { OrderSource, WorkItemKind } from '@rogo/api-schemas';

import { ChainRefusedError } from './errors.js';
import { aKindAtStart, kindRules } from './kinds.js';

export interface StoredChangeRequestOrder {
  // The later one.
  changeRequestId: string;
  // The earlier one.
  afterId: string;
  note: string | null;
  source: OrderSource;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoredWorkItemOrder {
  workItemId: string;
  afterWorkItemId: string;
  note: string | null;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// The customer's graph, as a store read it inside its transaction.
export interface OrderGraph {
  changeRequestOrder: readonly { changeRequestId: string; afterId: string }[];
  workItemOrder: readonly { workItemId: string; afterWorkItemId: string }[];
  // Each linked CR and its work item.
  links: readonly { changeRequestId: string; workItemId: string }[];
  // Every work item of the customer.
  workItemIds: readonly string[];
}

export type OrderEdge =
  | { kind: 'change_request'; changeRequestId: string; afterId: string }
  | { kind: 'work_item'; workItemId: string; afterWorkItemId: string };

// The graph's nodes: a CR; a work item's start (what its first change requests wait on); a work
// item's done (all of its change requests). Edges point from the later to the earlier:
// - a CR after a CR: `cr:x → cr:y`
// - a work item after a work item: `start:A → done:B`
// - a CR of A: `cr:x → start:A` (it waits on what A comes after) and `done:A → cr:x`
// - every work item: `done:A → start:A`, so two work items that have no change request yet
//   still close a cycle when each comes after the other: intake's approval creates change
//   requests without an order write, so the cycle it would make real is refused before it exists.
function edgesOf(graph: OrderGraph): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (from: string, to: string): void => {
    const list = out.get(from);
    if (list === undefined) out.set(from, [to]);
    else list.push(to);
  };
  for (const row of graph.changeRequestOrder) add(`cr:${row.changeRequestId}`, `cr:${row.afterId}`);
  for (const row of graph.workItemOrder) {
    add(`start:${row.workItemId}`, `done:${row.afterWorkItemId}`);
  }
  for (const link of graph.links) {
    add(`cr:${link.changeRequestId}`, `start:${link.workItemId}`);
    add(`done:${link.workItemId}`, `cr:${link.changeRequestId}`);
  }
  for (const id of graph.workItemIds) add(`done:${id}`, `start:${id}`);
  return out;
}

function reaches(edges: ReadonlyMap<string, readonly string[]>, from: string, to: string): boolean {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined || seen.has(node)) continue;
    if (node === to) return true;
    seen.add(node);
    stack.push(...(edges.get(node) ?? []));
  }
  return false;
}

// Whether adding the edge closes a cycle: the earlier end already reaches the later one.
export function closesCycle(graph: OrderGraph, edge: OrderEdge): boolean {
  const [later, earlier] =
    edge.kind === 'change_request'
      ? [`cr:${edge.changeRequestId}`, `cr:${edge.afterId}`]
      : [`start:${edge.workItemId}`, `done:${edge.afterWorkItemId}`];
  if (later === earlier) return true;
  return reaches(edgesOf(graph), earlier, later);
}

export function checkNoCycle(graph: OrderGraph, edge: OrderEdge): void {
  if (closesCycle(graph, edge)) {
    throw new ChainRefusedError('ORDER_CYCLE', 'That order would go round in a circle.');
  }
}

// An Initiative takes no order, on either side.
export function checkTakesOrder(kind: WorkItemKind): void {
  if (kindRules(kind).changeRequests === 'none') {
    throw new ChainRefusedError(
      'NOT_A_SOURCE',
      `${aKindAtStart(kind)} takes no order of its own; its Epics do.`,
    );
  }
}

// What an order row's source is, from the link source that wrote it: change request intake
// writes a plan's order; anything else is a person's.
export function orderSourceOf(feature: string): OrderSource {
  return feature === 'cr-intake' ? 'plan' : 'manual';
}
