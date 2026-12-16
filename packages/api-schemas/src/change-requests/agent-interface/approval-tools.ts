// The change request agent interface's approval tools (_plans/change-request-agent-interface.md,
// 2.6): what the operations System reads of the approval requests it made, and how it takes one
// back. A gated tool answers `needs_approval` with a request id; `pending_approvals` lists the
// System's own requests (pending by default) and `withdraw_request` withdraws one of its own while
// it is still pending — when the facts it was made on changed. A person decides the rest at the
// request's link (`/api/agent-approvals/:id`). Every result carries a `says` sentence.

import { z } from 'zod';

import {
  approvalRequestWireSchema,
  approvalStatusSchema,
  approvalSubjectSchema,
} from '../../platform/agent-approvals/approvals.js';

// ── Inputs ──────────────────────────────────────────────────────────────────

// The requests this System made, newest first. `status` defaults to pending only; `subject`
// narrows to one change request or work item.
export const pendingApprovalsInputSchema = z.object({
  status: z.array(approvalStatusSchema).min(1).max(7).default(['pending']),
  subject: approvalSubjectSchema.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

// Withdraw one of this System's own requests while it is pending.
export const withdrawRequestInputSchema = z.object({
  requestId: z.uuid(),
});

// Every approval tool, by name: what the route serves beside the read tools.
export const CR_APPROVAL_TOOL_INPUTS = {
  pending_approvals: pendingApprovalsInputSchema,
  withdraw_request: withdrawRequestInputSchema,
} as const;

export type CrApprovalToolName = keyof typeof CR_APPROVAL_TOOL_INPUTS;
export type CrApprovalToolInput<T extends CrApprovalToolName> = z.infer<
  (typeof CR_APPROVAL_TOOL_INPUTS)[T]
>;

// ── Results ─────────────────────────────────────────────────────────────────

export const pendingApprovalsResultSchema = z.object({
  says: z.string(),
  requests: z.array(approvalRequestWireSchema),
});
export type PendingApprovalsResult = z.infer<typeof pendingApprovalsResultSchema>;

// The request as it now stands; `changed` is false when it was no longer pending (already
// decided, expired or withdrawn) — nothing was changed then.
export const withdrawRequestResultSchema = z.object({
  says: z.string(),
  request: approvalRequestWireSchema,
  changed: z.boolean(),
});
export type WithdrawRequestResult = z.infer<typeof withdrawRequestResultSchema>;

export const CR_APPROVAL_TOOL_RESULTS = {
  pending_approvals: pendingApprovalsResultSchema,
  withdraw_request: withdrawRequestResultSchema,
} as const satisfies Record<CrApprovalToolName, z.ZodType>;

export type CrApprovalToolResult<T extends CrApprovalToolName> = z.infer<
  (typeof CR_APPROVAL_TOOL_RESULTS)[T]
>;
