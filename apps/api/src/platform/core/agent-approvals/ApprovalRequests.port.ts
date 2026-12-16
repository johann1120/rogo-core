// The approval requests' store (_plans/change-request-agent-interface.md, 2.1, 2.2): an agent's
// gated call, about one subject (a change request or a work item), held until a person decides.
// Every status change is ONE conditional write, so approve racing reject, withdraw or expiry has
// exactly one outcome: a method that loses its race returns null and changes nothing.
//
//   pending ──claim──▶ claimed ──finish──▶ approved | failed
//      │
//      ├──decidePending──▶ rejected | withdrawn
//      └──expireDue─────▶ expired
//
// In-memory in `__fakes__/InMemoryApprovalRequests.ts`, Postgres in
// `platform/infrastructure/data/prisma/PrismaApprovalRequests.ts`; one contract
// (test/port-contracts/ApprovalRequests.contract.ts) holds both to it.

import type { ApprovalResult, ApprovalStatus, ApprovalSubject } from '@rogo/api-schemas';

import type { ActionVia } from '../../../shared/core/domain/action-audit.js';

export type { ApprovalResult, ApprovalStatus, ApprovalSubject } from '@rogo/api-schemas';

export interface ApprovalRequest {
  readonly id: string;
  readonly subject: ApprovalSubject;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  // The fingerprint the request was made on; the executor compares it with the subject's now.
  readonly facts: Record<string, unknown>;
  readonly reason: string;
  // The requesting System's (or person's) id.
  readonly requestedBy: string;
  // The person behind a raw or via requester; null for a System or an invalid via id.
  readonly requestedBySub: string | null;
  // How a person through a model filed it (_plans/mvp-rework/11-rogo-toolsets.md, A2): the
  // conversation and the session's model, so the approved act's audit names them after a restart.
  // Null for a System's request. Outside the dedupe key and the fingerprint.
  readonly via: ActionVia | null;
  // sha256 of the requester, tool, subject, args and facts (`approvalDedupeKey`).
  readonly dedupeKey: string;
  readonly status: ApprovalStatus;
  // The approving or rejecting person; the requester for a withdraw; null while pending and for
  // an expiry.
  readonly decidedBy: string | null;
  // When the request reached its final status.
  readonly decidedAt: Date | null;
  readonly claimedAt: Date | null;
  // Set by the claim; the mutation carries it so a repeat can find its own outcome.
  readonly executionId: string | null;
  readonly result: ApprovalResult | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewApprovalRequest {
  readonly id: string;
  readonly subject: ApprovalSubject;
  readonly tool: string;
  readonly args: Record<string, unknown>;
  readonly facts: Record<string, unknown>;
  readonly reason: string;
  readonly requestedBy: string;
  readonly requestedBySub: string | null;
  readonly via?: ActionVia | null;
  readonly dedupeKey: string;
  readonly expiresAt: Date;
  // The write's clock: a pending request with this dedupe key that expired by `at` is expired
  // first, so it does not stand in for the new one.
  readonly at: Date;
}

export interface ApprovalClaim {
  readonly decidedBy: string;
  readonly executionId: string;
  readonly at: Date;
}

export interface ApprovalRequestFilter {
  readonly status?: readonly ApprovalStatus[];
  readonly requestedBy?: string;
  readonly requestedBySub?: string;
  // Every requester whose id starts so: one conversation's people (`via:<conversationId>:`).
  readonly requestedByPrefix?: string;
  // Decided (reached its final status) after this moment.
  readonly decidedSince?: Date;
  readonly subject?: ApprovalSubject;
  // Internal pagination, in the same descending (createdAt, id) order as the list.
  readonly before?: { readonly createdAt: Date; readonly id: string };
  // Newest first; default 50.
  readonly limit?: number;
}

export type ApprovalReference = Pick<ApprovalRequest, 'id' | 'subject' | 'createdAt'>;

export interface ApprovalRequests {
  // Stores the request, unless a live pending one has its dedupe key: then that one is returned,
  // unchanged, with `created: false`. Safe under concurrent identical calls (one row results).
  createOrFindPending(
    input: NewApprovalRequest,
  ): Promise<{ request: ApprovalRequest; created: boolean }>;
  byId(id: string): Promise<ApprovalRequest | null>;
  references(filter: ApprovalRequestFilter): Promise<ApprovalReference[]>;
  list(filter: ApprovalRequestFilter): Promise<ApprovalRequest[]>;
  // `pending -> claimed` while `expiresAt > at`, recording the person, `claimedAt = at` and the
  // execution id. One winner; null for every other caller and for a request that is not pending
  // or has expired.
  claim(id: string, claim: ApprovalClaim): Promise<ApprovalRequest | null>;
  // `pending -> rejected | withdrawn`, by `by`, at `at`. A withdraw names the requester: it
  // applies only when `requestedBy` matches. Null when the request was not pending (or not the
  // requester's).
  decidePending(
    id: string,
    to: 'rejected' | 'withdrawn',
    by: string,
    at: Date,
    requesterIds?: readonly string[],
  ): Promise<ApprovalRequest | null>;
  // Every pending request with `expiresAt <= at` becomes `expired`; returns those it changed.
  // `id` limits it to one request.
  expireDue(at: Date, id?: string): Promise<ApprovalRequest[]>;
  // `claimed -> approved | failed` with its result, only for the claim holding `executionId`.
  // Null when the request is no longer that claim's.
  finish(
    id: string,
    executionId: string,
    outcome: { status: 'approved' | 'failed'; result: ApprovalResult; at: Date },
  ): Promise<ApprovalRequest | null>;
  // Claimed requests whose `claimedAt` is before `before`, oldest first: what recovery handles.
  claimedBefore(before: Date, limit: number): Promise<ApprovalRequest[]>;
  // Recovery's own claim on an interrupted execution: moves `claimedAt` from `previous` to `at`
  // (same execution id). One winner among concurrent recoverers; null for the rest.
  reclaim(id: string, previous: Date, at: Date): Promise<ApprovalRequest | null>;
  // One sweep pass at a time across processes: true when `holder` holds the lease for `ttlMs`.
  takeLease(holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
}
