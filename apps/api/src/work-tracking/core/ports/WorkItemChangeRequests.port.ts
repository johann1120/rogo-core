import type { Carried } from '../domain/carried.js';
// Which change requests a work item has, and an Epic's plan
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d): the work
// items feature's published port for its links. Change request intake links
// each CR it creates and keeps an Epic's plan through it; the work items
// routes use it for a link made by hand and for the work item of a CR.
//
// The link is the work items feature's, the CR the CR workflow's: a link
// holds the CR's id and nothing else of it. Linking a To Do work item's first
// CR moves it to In Progress, in the same transaction; nothing else sets a
// status on its own.

import type { StoredEpicPlan, WorkItemKind, WorkItemStatus } from '@rogo/api-schemas';
import type {
  AdmissionRefusal,
  StartHoldReason,
  StartWaitsFor,
} from '../../../dispatch/core/ports/StartAdmission.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import type { RecordedActor } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import type { Readiness } from './WorkItemsInFlight.port.js';

// Who made a link or a plan version: `{ feature: 'cr-intake', id: <intake> }`,
// or `{ feature: 'manual', id: null }` for a person, by hand.
export interface LinkSource {
  feature: string;
  id: string | null;
}

export interface DoneWhenRef {
  // `DW1`
  id: string;
  // The line as written when the CR was linked: a line edited later reads as
  // not covered, rather than pointing at one that now says something else.
  text: string;
}

export interface LinkChangeRequestInput {
  changeRequestId: string;
  repositoryId: string;
  covers: DoneWhenRef[];
  // CRs of the same work item it comes after: an Epic's order. Only CRs
  // already linked to it; empty on every kind but an Epic. Written as
  // `change_request_order` rows (stage 4, 7a).
  after: string[];
  source: LinkSource;
}

export interface WorkItemChangeRequestLink {
  workItemId: string;
  changeRequestId: string;
  repositoryId: string;
  // The next free one of the work item when it was linked, from 1.
  position: number;
  covers: DoneWhenRef[];
  // Every CR it comes after, in any work item (stage 4, 7a).
  after: string[];
  source: LinkSource;
  createdAt: string;
}

export interface EpicPlanRecord {
  workItemId: string;
  version: number;
  plan: StoredEpicPlan;
  source: LinkSource;
  createdAt: string;
}

// The work item a CR belongs to, named.
export interface LinkedWorkItem {
  id: string;
  customerId: string;
  kind: WorkItemKind;
  number: number;
  displayNumber: string;
  title: string;
  status: WorkItemStatus;
}

// Why a link, an unlink or a plan was refused. Each is a fact about the
// records, so repeating the call cannot change it.
export type WorkItemLinkRefusal =
  // No work item has this id.
  | 'NO_WORK_ITEM'
  // Its kind has no change requests of its own (an Initiative's are its Epics').
  | 'TAKES_NO_CHANGE_REQUESTS'
  // The CR belongs to another work item already (`workItem` names it).
  | 'ALREADY_LINKED'
  // The CR is linked to this work item from another source.
  | 'LINKED_FROM_ANOTHER_SOURCE'
  // `after` names a CR that is not linked to this work item.
  | 'AFTER_OUTSIDE_WORK_ITEM'
  // `after` would make a CR come after itself.
  | 'AFTER_CYCLE'
  // Only an Epic has a plan.
  | 'NOT_AN_EPIC'
  // A plan's waves name a CR that is not linked to the Epic.
  | 'PLAN_NAMES_UNLINKED'
  // No link of this CR on this work item.
  | 'NOT_LINKED'
  // An intake made this link; only a link made by hand is removed by hand.
  | 'NOT_LINKED_BY_HAND'
  // Other CRs come after it, in any work item (`changeRequestIds`).
  | 'OTHERS_COME_AFTER';

export class WorkItemLinkRefusedError extends DomainError {
  constructor(
    readonly refusal: WorkItemLinkRefusal,
    message: string,
    readonly detail: {
      workItem?: LinkedWorkItem;
      changeRequestIds?: string[];
    } = {},
  ) {
    super(message);
    this.name = 'WorkItemLinkRefusedError';
  }
}

// Why a start was refused. Through the chain (stage 4, 7a): it waits on something still open,
// or something it comes after ended and nobody said start anyway — `readiness` says which. By
// the start admission (_plans/functional-areas/functional-area-hierarchy.md, 5.3): it is held
// beside started work — `OVERLAP_HELD` with the Dispatcher switched on (a permission to run them
// together is the way on), `OVERLAP_WARNING` with it off and nobody said start anyway; `reason`
// and `waitsFor` say why and for what.
export type StartRefusal = 'NOT_READY' | 'PREDECESSOR_ENDED' | 'OWNER_HOLD' | AdmissionRefusal;

export class StartRefusedError extends DomainError {
  // Held by the admission: why. Undefined for a refusal through the chain.
  readonly reason: StartHoldReason | undefined;
  // Held by the admission: every piece of started work it waits for. Empty otherwise.
  readonly waitsFor: StartWaitsFor[];

  constructor(
    readonly refusal: StartRefusal,
    message: string,
    // Through the chain: its readiness. Undefined for a refusal by the admission.
    readonly readiness?: Readiness,
    held?: { reason: StartHoldReason; waitsFor: StartWaitsFor[] },
  ) {
    super(message);
    this.name = 'StartRefusedError';
    this.reason = held?.reason;
    this.waitsFor = held?.waitsFor ?? [];
  }
}

export interface WorkItemChangeRequests {
  carried(changeRequestId: string, repositoryId: string, viewer: Viewer): Promise<Carried>;
  // Records the link and moves a To Do work item to In Progress, in one
  // transaction, at the next free position of the work item. Linking a CR
  // already linked to the same work item from the same source returns that
  // link unchanged.
  link(
    workItemId: string,
    input: LinkChangeRequestInput,
    viewer: Viewer,
  ): Promise<WorkItemChangeRequestLink>;
  // Its links in order, each with what it comes after.
  ofWorkItem(workItemId: string, viewer: Viewer): Promise<WorkItemChangeRequestLink[]>;
  // Writes the Epic's plan as a new version. The plan names the created CRs'
  // ids in place of the proposal's keys; its waves name only CRs linked to it.
  recordPlan(epicId: string, plan: StoredEpicPlan, source: LinkSource): Promise<EpicPlanRecord>;
  // The latest version; null when it has none.
  planOf(epicId: string): Promise<EpicPlanRecord | null>;
  // Removes a link made by hand; a plan that names the CR gets a version
  // without it.
  unlink(workItemId: string, changeRequestId: string, viewer: Viewer): Promise<void>;
  // The work item of each CR that has one, keyed by CR id, in one read.
  workItemsOf(
    changeRequestIds: readonly string[],
    viewer: Viewer,
  ): Promise<Map<string, LinkedWorkItem>>;
  // A draft a rework restated (stage 4, 9b): its link covers what the new plan says, comes after
  // what the plan says (the plan's own rows replaced), and is at the plan's new version.
  restateLink(
    changeRequestId: string,
    restated: { covers: DoneWhenRef[]; after: string[]; planVersion: number },
    viewer: Viewer,
  ): Promise<void>;
  // Starts a draft through the chain (stage 4, 7a): refused `StartRefusedError` while it waits,
  // or when something it comes after ended unless `anyway`; otherwise the CR workflow starts it
  // as `by`, carrying the notes of what it comes after. The CR workflow's own refusals
  // (`AlreadyStartedError`, the admission's `OVERLAP_HELD` / `OVERLAP_WARNING`, …) pass through;
  // `anyway` also acknowledges an overlap warning. `exempt`: the dev start route's, no hold
  // applies (functional-area-hierarchy 1.8). `audit`: an agent's act, written as the start's
  // `agent.action_taken` line once it started (_plans/work-tracking-agent-interface.md 3.2).
  startLinked(
    changeRequestId: string,
    options: { by: RecordedActor; anyway?: boolean; exempt?: boolean; audit?: ActionAuditContext },
    viewer: Viewer,
  ): Promise<{ workflowId: string; correlationId: string }>;
}

let _impl: WorkItemChangeRequests | undefined;

export function registerWorkItemChangeRequests(impl: WorkItemChangeRequests): void {
  _impl = impl;
}

export function getWorkItemChangeRequests(): WorkItemChangeRequests {
  if (!_impl) {
    throw new Error('WorkItemChangeRequests not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkItemChangeRequests(): void {
  _impl = undefined;
}
