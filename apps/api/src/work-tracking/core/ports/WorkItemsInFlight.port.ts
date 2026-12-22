// What the Dashboard reads of the work items feature
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): the work items
// it groups by, each change request's link and whether a draft's turn has
// come, and the areas open work items target (chunk 5). Implemented by
// `core/work-items/`.
//
// Whether a draft's turn has come is work items' alone, because only work
// items knows what a change request comes after (decision 2). Readiness reads
// the change requests' status, never their in-flight state, so it never calls
// PipelineView and PipelineView never reads a link.

import type {
  EndedPredecessor,
  InFlightWorkItemHeader,
  PredecessorRef,
  WorkItemKind,
  WorkItemStatus,
} from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

// What a draft waits on or was ended by, named for the screens: a change request it comes after,
// or a work item its work item comes after that has no change request yet (stage 4, 7a).
export type ReadinessRef = PredecessorRef;

// A draft's turn, from what it comes after.
export type Readiness =
  // Everything it comes after completed (merged or with its PR open), and every work item with
  // no change request it waits on is Done. `since`: the newest of those; when it was linked
  // when it comes after nothing (approve links a change request as it creates it).
  | { kind: 'ready'; since: string }
  // Some it comes after are still open: these.
  | { kind: 'waits'; on: ReadinessRef[] }
  // Some it comes after failed or were cancelled: these, and when each ended; the person
  // decides (Start anyway, or Cancel).
  | { kind: 'ended'; by: EndedPredecessor[] };

export interface ChangeRequestLinkInFlight {
  workItemId: string;
  // Its place in the work item: the plan's order.
  position: number;
  // Every CR it comes after, in any work item (stage 4, 7a).
  after: string[];
  readiness: Readiness;
  // Every CR it waits on through the chain: its own `after`, and, in its work item's first wave,
  // the change requests of the work items its work item comes after (7c: the Dispatcher leaves
  // their commits and overlaps out).
  predecessors: string[];
  // Every work item it waits on that has no change request yet (its readiness's `waits` on a work
  // item, `workItemsWaitedOn`): the Dispatcher holds it before implementation on these as on
  // `predecessors`, so an earlier work item is built first even before its intake has run.
  waitsOnWorkItems: string[];
  // The Epic's plan version it started or was restated under; null before it starts.
  planVersion: number | null;
  // Each newer version of its Epic's plan whose `affected` names it, with what changes for it
  // (7c: `plan_moved`; only a rework writes `affected`, 9b).
  planMoved: { version: number; what: string }[];
}

export interface OpenTargets {
  workItemId: string;
  displayNumber: string;
  kind: WorkItemKind;
  title: string;
  status: WorkItemStatus;
  targets: { repositoryId: string; functionalAreaId: string }[];
  // The work items it comes after (stage 4, 7a); the Dispatcher's "nothing before it".
  after: string[];
}

export interface WorkItemsInFlight {
  // Independent of any CR Done window: open work whose live CRs all ended.
  readyToClose(customerId: string, viewer: Viewer): Promise<InFlightWorkItemHeader[]>;
  // The work items the Dashboard groups by; an unknown id is left out.
  headers(
    customerId: string,
    workItemIds: string[],
    viewer: Viewer,
  ): Promise<InFlightWorkItemHeader[]>;
  // Each change request's work item, what it comes after, and whether its turn
  // has come. A change request with no work item is left out.
  links(
    changeRequestIds: string[],
    viewer: Viewer,
  ): Promise<Map<string, ChangeRequestLinkInFlight>>;
  // Every open work item (To Do, In Progress) of the customer and the areas it
  // targets; with `doneSince`, also those marked Done since then.
  openTargets(customerId: string, viewer: Viewer, doneSince?: Date): Promise<OpenTargets[]>;
  // The change requests of a work item; of an Initiative, its Epics' (R26).
  changeRequestsOf(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<string[] | null>;
}

let _impl: WorkItemsInFlight | undefined;

export function registerWorkItemsInFlight(impl: WorkItemsInFlight): void {
  _impl = impl;
}

export function getWorkItemsInFlight(): WorkItemsInFlight {
  if (!_impl) {
    throw new Error('WorkItemsInFlight not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkItemsInFlight(): void {
  _impl = undefined;
}
