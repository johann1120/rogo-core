// Where proposed work items are kept (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.1):
// `work_tracking.work_item_proposals`, one row per System/key or person/customer/key. The rules
// (whose customer, what a key's status allows) are `proposals.ts`'s. Every decision is a
// conditional write that answers null when the row was no longer in the status it started from,
// so two accepts at once file one work item.
//
// A System proposal's decision and its signal commit together; person proposals pass no signal. An
// accept, a decline and the link of an accept's work item take the `work.signal.proposal_decided`
// row `proposals.ts` built, and write it to the signal outbox only when the decision itself was
// written, in the decision's transaction. A row whose cause key the outbox has already is not
// written again, and the decision still stands.

import type { ProposalProposerIdentity, WorkItemProposalListStatus } from '@rogo/api-schemas';

import type { NewSignal } from '../../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { WorkItemProposal } from '../../ports/WorkItemProposals.port.js';

export type NewProposal = Omit<
  WorkItemProposal,
  | 'status'
  | 'decidedBy'
  | 'decidedAt'
  | 'note'
  | 'projectId'
  | 'fileInProjectId'
  | 'workItemId'
  | 'workItemRef'
  | 'filingError'
  | 'createdAt'
  | 'updatedAt'
> & { fileInProjectId?: string | null };

export interface WorkItemProposalStore {
  // Null when the System has a proposal with the key already.
  add(proposal: NewProposal, signal?: NewSignal | null): Promise<WorkItemProposal | null>;
  get(id: string): Promise<WorkItemProposal | null>;
  byKey(
    proposer: ProposalProposerIdentity,
    customerId: string,
    key: string,
  ): Promise<WorkItemProposal | null>;
  // The proposal a work item was filed from (the accept that linked it); null when a person filed
  // it (_plans/work-tracking-agent-interface.md, 2.4: what `explain_work_item` names).
  byWorkItem(workItemId: string): Promise<WorkItemProposal | null>;
  // Newest first.
  ofProposer(
    proposer: ProposalProposerIdentity,
    customerId: string,
    query: { status?: WorkItemProposal['status']; limit: number },
  ): Promise<WorkItemProposal[]>;
  // A customer's proposals linked to one change request, every System's, in every status, oldest
  // first (a change request's review follow-ups on its page, design-review-convergence 8.9).
  ofChangeRequest(customerId: string, changeRequestId: string): Promise<WorkItemProposal[]>;
  // Newest first. `open`: pending, and accepted with no work item.
  ofCustomer(customerId: string, status: WorkItemProposalListStatus): Promise<WorkItemProposal[]>;
  // pending → accepted, with its signal; null when it was not pending (no signal is written then).
  accept(
    id: string,
    decision: { decidedBy: string; decidedAt: Date; projectId: string | null },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null>;
  // pending → declined, with its signal; null when it was not pending (no signal is written then).
  decline(
    id: string,
    decision: { decidedBy: string; decidedAt: Date; note: string | null },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null>;
  // declined → pending, the decision cleared; null when it was not declined.
  reconsider(id: string): Promise<WorkItemProposal | null>;
  // Why filing an accepted proposal's work item failed; nothing when it is not accepted, or
  // has its work item already.
  setFilingError(id: string, error: string): Promise<void>;
  // The work item an accept filed, its filing error cleared, with the signal naming it; null when
  // it was not accepted, or has one already (no signal is written then).
  linkWorkItem(
    id: string,
    workItem: { id: string; ref: string },
    signal: NewSignal | null,
  ): Promise<WorkItemProposal | null>;
}
