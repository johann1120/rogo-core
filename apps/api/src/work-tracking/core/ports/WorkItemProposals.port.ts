// Proposed work items (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.3): the work items
// feature's published port for System and person proposals. Tools propose and read the caller's
// own through it, and the Work items page's routes list, accept, decline, reconsider and file. A
// proposal is inert: nothing is filed until a person accepts it, and Rogo then files the draft as
// that person through `WorkItemCreator`, with the proposer as reporter.

import type {
  ProposalProposer,
  ProposalProposerIdentity,
  WorkItemProposalDraft,
  WorkItemProposalKind,
  WorkItemProposalListStatus,
  WorkItemProposalStatus,
} from '@rogo/api-schemas';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { PersonActor, ToolCaller } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';

export interface WorkItemProposal {
  id: string;
  customerId: string;
  proposer: ProposalProposerIdentity;
  // The bot's own name, when Systems share one System.
  proposedBy: string | null;
  key: string;
  kind: WorkItemProposalKind;
  draft: WorkItemProposalDraft;
  rationale: string;
  changeRequestId: string | null;
  status: WorkItemProposalStatus;
  decidedBy: string | null;
  decidedAt: Date | null;
  note: string | null;
  // The project the accept filed it in.
  projectId: string | null;
  // Set on a proposal that is filed as a work item when accepted, never captured as an idea: the
  // project it is filed in unless the person picks another. Null on every other proposal.
  fileInProjectId: string | null;
  workItemId: string | null;
  workItemRef: string | null;
  // An accept whose filing failed: why (failures-always-visible 1.4). Cleared
  // when File it lands.
  filingError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

// A proposal and where a person opens it (`<WEB_ORIGIN>/work-item-proposals/<id>`).
export interface LinkedProposal {
  proposal: WorkItemProposal;
  link: string;
}

// On the page: who proposed it, by name, and its change request's number.
export interface CapturedProposalIdea {
  id: string;
  title: string;
}

export interface ListedProposal extends LinkedProposal {
  captureAsIdea?: true;
  idea?: CapturedProposalIdea;
  proposer: ProposalProposer;
  changeRequestRef: string | null;
}

export interface ProposeInput {
  kind: WorkItemProposalKind;
  draft: WorkItemProposalDraft;
  rationale: string;
  key: string;
  proposedBy?: string;
  changeRequestId?: string;
  fileInProjectId?: string;
}

// An accept or a File it: the work item it filed, or why the filing did not finish.
export interface FiledProposal {
  idea?: CapturedProposalIdea;
  proposal: ListedProposal;
  workItem: { id: string; displayNumber: string } | null;
  filingError: string | null;
}

export type ProposalRefusal =
  // No proposal with this id in the customer the request names.
  | 'NOT_FOUND'
  // An operations System with no proposals customer set.
  | 'NO_PROPOSALS_CUSTOMER'
  // A change request of another customer (or none).
  | 'OUTSIDE_CUSTOMER'
  // The key was declined; a person reconsiders it first.
  | 'DECLINED'
  // Accepted already: an accept is final.
  | 'ALREADY_ACCEPTED'
  // Decline on a proposal that is not pending.
  | 'NOT_PENDING'
  // Reconsider on a proposal that is not declined.
  | 'NOT_DECLINED'
  | 'FILES_GONE'
  // File it on a proposal that is not accepted.
  | 'NOT_ACCEPTED';

export class ProposalRefusedError extends DomainError {
  constructor(
    readonly refusal: ProposalRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ProposalRefusedError';
  }
}

export interface WorkItemProposals {
  // A caller's proposal in its customer, or an operations System's proposals customer. A
  // pending key returns that proposal and an accepted one returns it with its work item; a declined
  // key is refused DECLINED. The draft is checked as the form's input is, project aside:
  // `WorkItemProblemsError`, also for a `fileInProjectId` that is not one of the customer's.
  propose(caller: ToolCaller, input: ProposeInput, viewer: Viewer): Promise<LinkedProposal>;
  // The caller's own proposal under a key, in any status; null when it proposed none.
  byKey(caller: ToolCaller, key: string): Promise<LinkedProposal | null>;
  // The caller's own, newest first; a person's list stays within the selected customer.
  listFor(
    caller: ToolCaller,
    query: { status?: WorkItemProposalStatus; limit: number },
  ): Promise<LinkedProposal[]>;
  // Every proposal linked to one change request, every System's, in every status, oldest first,
  // under the change request's own customer — the review follow-ups its page lists
  // (design-review-convergence 8.9). `customerId` null and none listed when its repository is no
  // customer's; null when there is no change request with the id.
  ofChangeRequest(
    changeRequestId: string,
    viewer: Viewer,
  ): Promise<{ customerId: string | null; proposals: ListedProposal[] } | null>;
  // A customer's, for the page, newest first.
  list(
    customerId: string,
    status: WorkItemProposalListStatus,
    viewer: Viewer,
  ): Promise<ListedProposal[]>;
  // One of a customer's; NOT_FOUND for another customer's.
  get(customerId: string, id: string, viewer: Viewer): Promise<ListedProposal>;
  // The proposal one of a customer's work items was filed from; null when a person filed it, or
  // the work item is another customer's (_plans/work-tracking-agent-interface.md, 2.4).
  ofWorkItem(
    customerId: string,
    workItemId: string,
    viewer: Viewer,
  ): Promise<ListedProposal | null>;
  // The customer a proposal belongs to; null when there is none with the id.
  customerOf(id: string): Promise<string | null>;
  // Files the draft as the person, in the project given, else the proposal's `fileInProjectId`,
  // else the change request's. A problem with
  // the work item answers `WorkItemProblemsError` and leaves it pending; a filing that fails after
  // the accept is written leaves it accepted with no work item (`filingError`).
  accept(
    person: PersonActor,
    customerId: string,
    id: string,
    options: { projectId?: string },
    viewer: Viewer,
  ): Promise<FiledProposal>;
  // An accepted proposal with no work item, filed when a person asks; one that has its work item
  // returns it.
  fileIt(
    person: PersonActor,
    customerId: string,
    id: string,
    viewer: Viewer,
  ): Promise<FiledProposal>;
  decline(
    person: PersonActor,
    customerId: string,
    id: string,
    viewer: Viewer,
    note?: string,
  ): Promise<ListedProposal>;
  // Declined → pending.
  reconsider(customerId: string, id: string, viewer: Viewer): Promise<ListedProposal>;
}

let _impl: WorkItemProposals | undefined;

export function registerWorkItemProposals(impl: WorkItemProposals): void {
  _impl = impl;
}

export function getWorkItemProposals(): WorkItemProposals {
  if (!_impl) {
    throw new Error('WorkItemProposals not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetWorkItemProposals(): void {
  _impl = undefined;
}
