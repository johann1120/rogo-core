// Whether a change request's turn has come, from what it comes after
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b; stage 4, 7a: the chain). Pure. The
// one place it is decided (`rule.readiness-decided-once`): the Work Items pane and the Dashboard
// read it from the api, and a start through the chain asks it. It matters for a draft.
//
// Only work items knows what a change request comes after, so the rule is here (decision 2). It
// reads each change request's `status` and `completedAt`, never its in-flight `state`: that
// comes from PipelineView, which reads no link, so neither calls the other.
//
// A draft's predecessors (stage 4, 7a, "Readiness reads the chain"):
// 1. its own: every `change_request_order` row where it is the later one;
// 2. its work item's: when it has no predecessor inside its own work item (its work item's
//    first wave), for each work item its work item comes after, every change request of that
//    work item that is not cancelled; and when it has none that is not cancelled, the work item
//    itself.
//
// - One ended (a change request failed or cancelled, a work item with none canceled): `ended`,
//   and the person decides (Start anyway, or Cancel). An ended one outranks one still open. A
//   failed change request of an earlier work item ends its successors until a person cancels it
//   or starts each anyway: there is no "superseded".
// - One not done (a change request not completed, a work item with none To Do or In Progress):
//   it `waits` on those.
// - Otherwise `ready`, since the newest completion; since it was linked when it has none.
//
// A change request or a work item it comes after that no longer exists counts for nothing.

import type { EndedPredecessor } from '@rogo/api-schemas';

import type { ChangeRequestSummary } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import type { Readiness, ReadinessRef } from '../ports/WorkItemsInFlight.port.js';

import { displayNumber } from './kinds.js';
import type { StoredLink } from './links.js';
import type { StoredChangeRequestOrder, StoredWorkItemOrder } from './order.js';
import type { WorkItemListSource } from './types.js';

// What readiness reads of the chain, for a set of change requests (`chain.ts` loads it).
export interface ChainFacts {
  // Each asked CR's link, and every link of its work item (for the first wave).
  links: ReadonlyMap<string, StoredLink>;
  // What each asked CR comes after.
  comesAfter: ReadonlyMap<string, readonly StoredChangeRequestOrder[]>;
  // What each of their work items comes after.
  workItemAfter: ReadonlyMap<string, readonly StoredWorkItemOrder[]>;
  // Every work item a work item of theirs comes after.
  predecessorItems: ReadonlyMap<string, WorkItemListSource>;
  // Every CR named: what they come after, and the predecessor work items' own.
  summaries: ReadonlyMap<string, ChangeRequestSummary>;
}

// One predecessor, resolved.
export type Predecessor =
  | { kind: 'change_request'; summary: ChangeRequestSummary }
  | { kind: 'work_item'; item: WorkItemListSource };

// Whether any CR it comes after is linked to its own work item.
export function inFirstWave(changeRequestId: string, facts: ChainFacts): boolean {
  const own = facts.links.get(changeRequestId);
  if (own === undefined) return true;
  return !(facts.comesAfter.get(changeRequestId) ?? []).some(
    (row) => facts.links.get(row.afterId)?.workItemId === own.workItemId,
  );
}

// Its predecessors, each once: its own, then its work item's.
export function predecessorsOf(changeRequestId: string, facts: ChainFacts): Predecessor[] {
  const out: Predecessor[] = [];
  const seen = new Set<string>();
  const push = (p: Predecessor): void => {
    const key = p.kind === 'change_request' ? `cr:${p.summary.id}` : `wi:${p.item.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(p);
  };
  for (const row of facts.comesAfter.get(changeRequestId) ?? []) {
    const summary = facts.summaries.get(row.afterId);
    if (summary !== undefined) push({ kind: 'change_request', summary });
  }
  const link = facts.links.get(changeRequestId);
  if (link === undefined || !inFirstWave(changeRequestId, facts)) return out;
  for (const row of facts.workItemAfter.get(link.workItemId) ?? []) {
    const item = facts.predecessorItems.get(row.afterWorkItemId);
    if (item === undefined) continue;
    for (const p of itemPredecessors(item, facts.summaries)) push(p);
  }
  return out;
}

function itemPredecessors(
  item: WorkItemListSource,
  summaries: ReadonlyMap<string, ChangeRequestSummary>,
): Predecessor[] {
  const open = item.changeRequestIds.flatMap((id) => {
    const summary = summaries.get(id);
    return summary === undefined || summary.status === 'cancelled' ? [] : [summary];
  });
  return open.length > 0
    ? open.map((summary) => ({ kind: 'change_request', summary }))
    : [{ kind: 'work_item', item }];
}

export function itemWaitState(
  item: WorkItemListSource,
  summaries: ReadonlyMap<string, ChangeRequestSummary>,
  merged: ReadonlySet<string>,
) {
  const predecessors = itemPredecessors(item, summaries);
  if (predecessors.some((p) => endedOf(p).length)) return 'ended';
  if (item.changeRequestIds.some((id) => !summaries.has(id))) return 'waiting';
  if (
    predecessors.some(
      (p) => !isDone(p) || (p.kind === 'change_request' && !merged.has(p.summary.id)),
    )
  )
    return 'waiting';
  return 'merged';
}

function refOf(p: Predecessor): ReadinessRef {
  return p.kind === 'change_request'
    ? {
        kind: 'change_request',
        id: p.summary.id,
        displayNumber: p.summary.displayNumber,
        status: p.summary.status,
      }
    : {
        kind: 'work_item',
        id: p.item.id,
        displayNumber: displayNumber(p.item.kind, p.item.number),
        status: p.item.status,
      };
}

// The summary names no end time: its last change, which is the end unless something touched
// the row after.
function endedOf(p: Predecessor): EndedPredecessor[] {
  if (p.kind === 'change_request') {
    const { status } = p.summary;
    return status === 'failed' || status === 'cancelled'
      ? [
          {
            kind: 'change_request',
            id: p.summary.id,
            displayNumber: p.summary.displayNumber,
            status,
            endedAt: p.summary.updatedAt,
          },
        ]
      : [];
  }
  return p.item.status === 'canceled'
    ? [
        {
          kind: 'work_item',
          id: p.item.id,
          displayNumber: displayNumber(p.item.kind, p.item.number),
          status: 'canceled',
          endedAt: p.item.updatedAt.toISOString(),
        },
      ]
    : [];
}

function isDone(p: Predecessor): boolean {
  return p.kind === 'change_request' ? p.summary.status === 'completed' : p.item.status === 'done';
}

// When a done one was done. A summary that carries no completion time (a row completed before
// it was recorded) says when it last changed; a work item, when it last changed.
function doneAt(p: Predecessor): number {
  return p.kind === 'change_request'
    ? Date.parse(p.summary.completedAt ?? p.summary.updatedAt)
    : p.item.updatedAt.getTime();
}

export function readinessOf(changeRequestId: string, linkedAt: Date, facts: ChainFacts): Readiness {
  const before = predecessorsOf(changeRequestId, facts);
  const ended = before.flatMap((p) => endedOf(p));
  if (ended.length > 0) return { kind: 'ended', by: ended };
  const waits = before.filter((p) => !isDone(p));
  if (waits.length > 0) return { kind: 'waits', on: waits.map((p) => refOf(p)) };
  const since =
    before.length === 0 ? linkedAt : new Date(Math.max(...before.map((p) => doneAt(p))));
  return { kind: 'ready', since: since.toISOString() };
}

// The work items with no change request yet that a readiness waits on: an earlier work item whose
// intake has not run. Its change requests, once it has some, are `predecessors` instead.
export function workItemsWaitedOn(readiness: Readiness): string[] {
  if (readiness.kind !== 'waits') return [];
  return readiness.on.flatMap((on) => (on.kind === 'work_item' ? [on.id] : []));
}
