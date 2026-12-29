// Agent approvals (_plans/change-request-agent-interface.md, Phase 2): an agent's call that the
// policy gates is stored as a request and answered `needs_approval` with a link; a person opens
// the link (`GET /api/agent-approvals/:id`) and approves or rejects it. An approve runs the stored
// call once, on the state the request was made on. Shared by every agent interface: the subject
// is a change request or a work item.

import { z } from 'zod';

export const approvalSubjectKindSchema = z.enum([
  'change_request',
  'work_item',
  'product',
  'project',
  'feature',
  'area',
  'idea',
  'customer',
]);
export type ApprovalSubjectKind = z.infer<typeof approvalSubjectKindSchema>;

export const approvalSubjectSchema = z.object({
  kind: approvalSubjectKindSchema,
  id: z.uuid(),
});
export type ApprovalSubject = z.infer<typeof approvalSubjectSchema>;

// - `pending`: waits for a person; the requester may withdraw it; past `expiresAt` it expires.
// - `claimed`: a person approved it and its call is running (or was interrupted, and recovery
//   finishes it by its execution id).
// - `approved`: the call ran; `result.code` is `done`.
// - `failed`: the call did not complete. `result.code` says why: `stale` (the subject moved since
//   the request was made; nothing was done) or `failed` (`result.effect` says what, if anything,
//   did happen).
// - `rejected` / `withdrawn` / `expired`: never ran.
export const approvalStatusSchema = z.enum([
  'pending',
  'claimed',
  'approved',
  'rejected',
  'withdrawn',
  'expired',
  'failed',
]);
export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

// The statuses no decision changes any more.
export const APPROVAL_DECIDED_STATUSES = [
  'approved',
  'rejected',
  'withdrawn',
  'expired',
  'failed',
] as const satisfies readonly ApprovalStatus[];

export const approvalResultCodeSchema = z.enum(['done', 'stale', 'failed']);
export type ApprovalResultCode = z.infer<typeof approvalResultCodeSchema>;

// What an approved or failed request's call came to.
export const approvalResultSchema = z.object({
  code: approvalResultCodeSchema,
  // In words, for the page and the agent.
  message: z.string(),
  // `done`: what the executor returned.
  output: z.unknown().optional(),
  // `stale`: the facts the request was made on, and the subject's now.
  expected: z.record(z.string(), z.unknown()).optional(),
  actual: z.record(z.string(), z.unknown()).optional(),
  // `failed`: what, if anything, happened before the call stopped; absent when nothing did.
  effect: z.unknown().optional(),
  // `failed`: the service's refusal code, as its route answers it (`ORDER_CYCLE`, `NOT_LINKED`…);
  // absent when the executor named none.
  refusal: z.string().optional(),
  // Recorded by recovery after an interrupted execution.
  recovered: z.boolean().optional(),
});
export type ApprovalResult = z.infer<typeof approvalResultSchema>;

// What `GET /api/agent-approvals/:id` returns.
export const approvalRequestWireSchema = z.object({
  id: z.uuid(),
  subject: approvalSubjectSchema,
  tool: z.string(),
  // The call in words ("Approve the plan review of CR-12").
  toolSays: z.string(),
  // Where a person opens it (`<WEB_ORIGIN>/approvals/<id>`): what the bot hands the operator.
  approveUrl: z.string(),
  args: z.record(z.string(), z.unknown()),
  facts: z.record(z.string(), z.unknown()),
  reason: z.string(),
  requestedBy: z.string(),
  status: approvalStatusSchema,
  decidedBy: z.string().nullable(),
  decidedAt: z.iso.datetime().nullable(),
  claimedAt: z.iso.datetime().nullable(),
  executionId: z.uuid().nullable(),
  result: approvalResultSchema.nullable(),
  expiresAt: z.iso.datetime(),
  createdAt: z.iso.datetime(),
});
export type ApprovalRequestWire = z.infer<typeof approvalRequestWireSchema>;

// The body of `POST /api/agent-approvals/:id/approve` and `/reject`: empty — the decision is the
// route; nothing else is sent or stored. The body may also be absent.
export const approvalDecisionBodySchema = z.object({});
export type ApprovalDecisionBody = z.infer<typeof approvalDecisionBodySchema>;

// What a decision answers: the request as it now stands, and whether this call changed it (false
// when the request was already decided — approving or rejecting a decided request is a no-op).
export const approvalDecisionResultSchema = z.object({
  request: approvalRequestWireSchema,
  changed: z.boolean(),
});
export type ApprovalDecisionResult = z.infer<typeof approvalDecisionResultSchema>;

// What a gated tool call answers: nothing was done; a person decides at `approveUrl`.
export const needsApprovalResultSchema = z.object({
  status: z.literal('needs_approval'),
  requestId: z.uuid(),
  summary: z.string(),
  approveUrl: z.string(),
});
export type NeedsApprovalResult = z.infer<typeof needsApprovalResultSchema>;
