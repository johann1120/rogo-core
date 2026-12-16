// What the work items feature refuses, as DomainErrors the routes turn into HTTP
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).

import type { WorkItemProblem } from '@rogo/api-schemas';
import type { ChangeRequestSummary } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { DomainError } from '../../../shared/core/domain/errors.js';

import type { WorkItem, WorkItemRefRow } from './types.js';

// No work item with this id in this customer. A work item of another customer
// is not found, not forbidden: nothing crosses customers.
export class WorkItemNotFoundError extends DomainError {
  constructor(readonly id: string) {
    super(`Work item ${id} not found`);
    this.name = 'WorkItemNotFoundError';
  }
}

// A write started from an `updatedAt` that is no longer current. Nothing was
// written; `current` is what is stored now, for the form to offer Reload or
// Keep mine.
export class StaleWorkItemError extends DomainError {
  constructor(readonly current: WorkItem) {
    super('The work item was changed since it was read.');
    this.name = 'StaleWorkItemError';
  }
}

// Other work items are marked a duplicate of this one, so it cannot be deleted.
export class HasDuplicatesError extends DomainError {
  constructor(readonly duplicates: WorkItemRefRow[]) {
    super('Other work items are marked a duplicate of this one.');
    this.name = 'HasDuplicatesError';
  }
}

// Every problem with a write, at once: the rules, and the checks against org
// data and the code map.
export class WorkItemProblemsError extends DomainError {
  constructor(readonly problems: WorkItemProblem[]) {
    super(problems.map((p) => p.message).join(' '));
    this.name = 'WorkItemProblemsError';
  }
}

// ── change requests (stage 2, chunk 4d) ─────────────────────────────────────

// The work item has change requests, so it is not deleted, and not made an
// Epic. Each is named by its summary; a link whose CR no longer exists does
// not count.
export class HasChangeRequestsError extends DomainError {
  constructor(readonly changeRequests: ChangeRequestSummary[]) {
    super('It has change requests.');
    this.name = 'HasChangeRequestsError';
  }
}

// What a store finds inside its transaction: links it was not told it may
// drop. The service names their CRs (`HasChangeRequestsError`).
export class WorkItemHasLinksError extends DomainError {
  constructor(readonly changeRequestIds: string[]) {
    super('The work item has change requests.');
    this.name = 'WorkItemHasLinksError';
  }
}

export class ChangeRequestNotFoundError extends DomainError {
  constructor(readonly id: string) {
    super(`Change request ${id} not found`);
    this.name = 'ChangeRequestNotFoundError';
  }
}

// Why a person's link is refused, beyond the port's own refusals.
export type HandLinkRefusal =
  // The CR is in a repository none of the work item's projects has.
  | 'OUTSIDE_ITS_REPOSITORIES'
  // A Request, a Bug or Tech debt has one change request that is not
  // cancelled or failed already (`changeRequests` names it).
  | 'ALREADY_HAS_A_CHANGE_REQUEST';

export class HandLinkRefusedError extends DomainError {
  constructor(
    readonly refusal: HandLinkRefusal,
    message: string,
    readonly changeRequests: ChangeRequestSummary[] = [],
  ) {
    super(message);
    this.name = 'HandLinkRefusedError';
  }
}

// Make it an Epic, refused: it is one already, its kind is not made one, or
// it is closed.
export class CannotConvertError extends DomainError {
  constructor(message: string) {
    super(message);
    this.name = 'CannotConvertError';
  }
}

// ── the chain (stage 4, 7a) ─────────────────────────────────────────────────

// Why an order row, or a start through the chain, is refused.
export type ChainRefusal =
  // A change request or a work item of another customer.
  | 'OUTSIDE_CUSTOMER'
  // The later change request has started: its order is history.
  | 'NOT_A_DRAFT'
  // The row would close a cycle over the customer's graph.
  | 'ORDER_CYCLE'
  // An Initiative takes no order: its Epics do.
  | 'NOT_A_SOURCE'
  // The later change request has no work item: the chain is work items'.
  | 'NOT_LINKED'
  // No such row.
  | 'NO_SUCH_ORDER';

export class ChainRefusedError extends DomainError {
  constructor(
    readonly refusal: ChainRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'ChainRefusedError';
  }
}

// A work item something comes after is not deleted (the foreign key's RESTRICT). `after` names
// the work items that come after it.
export class ComesBeforeOthersError extends DomainError {
  constructor(readonly after: WorkItemRefRow[]) {
    super('Other work items come after this one.');
    this.name = 'ComesBeforeOthersError';
  }
}
