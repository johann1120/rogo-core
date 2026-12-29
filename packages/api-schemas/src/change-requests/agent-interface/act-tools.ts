// The change request agent interface's act tools (_plans/change-request-agent-interface.md, 3.4
// and Phase 4): the tools that change state. Each one either acts at once — when the policy
// (`features/agent-interface/policy.ts`) lets the operations System act alone — or stores the call
// as an approval request and answers `needs_approval` with the link a person opens. Every act tool
// takes the agent's `reason`, which rides on the audit line of whatever it does.

import { z } from 'zod';

import { needsApprovalResultSchema } from '../../platform/agent-approvals/approvals.js';

const changeRequestId = z.uuid();
// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);

// ── Inputs ──────────────────────────────────────────────────────────────────

// Ticket reconciliation: deliver every pending ticket of the change request whose deliverable is
// committed on its branch. It does not recover a workflow (`recover_cr` does).
export const reconcileCrInputSchema = z.object({ changeRequestId, reason });

// Redo the failed step — only that step — on its failed attempt. `failedRecordId` binds the call
// to the attempt the agent saw (`cause.identity.failedRecordId`); a call made on another attempt
// needs approval.
export const retryStepInputSchema = z.object({
  changeRequestId,
  failedRecordId: z.string().trim().min(1).max(100).optional(),
  reason,
});

// Resume a change request the Dispatcher paused.
export const resumeCrInputSchema = z.object({ changeRequestId, reason });

// Start a draft whose turn has come, as the Dispatcher would.
export const startReadyDraftInputSchema = z.object({ changeRequestId, reason });

// `unblock_cr` (_plans/dispatcher-keeps-work-moving.md, 4.2): for a running change request that is
// stuck or failed, what to do about it (`read`, free), or doing it (`act`, always a person's
// approval). The read answers `readOrActResultSchema`'s `read` with the service's result
// (`unblockResultSchema`).
export const unblockCrInputSchema = z.object({
  changeRequestId,
  mode: z.enum(['read', 'act']).default('read'),
  reason,
});

// Drop one step of the accepted plan (_plans/agent-cr-wait-note-and-step-handoff.md 4.2): the
// developer is not held to it, a running one is told, a park on it moves on, nothing is redone.
// `reason` is the skip's own, shown where the step is.
export const skipStepInputSchema = z.object({
  changeRequestId,
  // The plan's phase id (`P1`), not a change request phase row.
  planPhaseId: z.string().trim().min(1).max(40),
  stepId: z.string().trim().min(1).max(40),
  reason,
});
export type SkipStepInput = z.infer<typeof skipStepInputSchema>;

// The CR page's Skip (`POST /api/change-requests/:id/skip-step`, 5.2): the same, the change
// request in the path.
export const skipStepBodySchema = skipStepInputSchema.omit({ changeRequestId: true });
export type SkipStepBody = z.infer<typeof skipStepBodySchema>;

// What a skip did after recording it: only recorded, told the running developer, or ran the parked
// step again; with the sentence the page shows.
export const skipStepResponseSchema = z.object({
  did: z.enum(['recorded', 'noted_run', 'resumed_park']),
  says: z.string(),
});
export type SkipStepResponse = z.infer<typeof skipStepResponseSchema>;

// Change one step of the accepted plan (_plans/plan-amend-step.md): its title, `does`, `doneMeans`
// or `verifies`, at least one. Always a person's approval. Laid over the planner's delivery for
// every reader; the reviews see it as a settled decision. Redoes nothing: what runs next is the
// caller's (`retry_step`, `resume_cr`).
const stepText = z.string().trim().min(1).max(600);
export const planAmendInputSchema = z
  .object({
    changeRequestId,
    planPhaseId: z.string().trim().min(1).max(40),
    stepId: z.string().trim().min(1).max(40),
    title: z.string().trim().min(1).max(120).optional(),
    does: z.array(stepText).min(1).max(8).optional(),
    doneMeans: z.array(stepText).min(1).max(20).optional(),
    verifies: z.array(z.string().trim().min(1).max(20)).max(40).optional(),
    reason,
  })
  .refine(
    (input) =>
      input.title !== undefined ||
      input.does !== undefined ||
      input.doneMeans !== undefined ||
      input.verifies !== undefined,
    { message: 'name at least one of title, does, doneMeans, verifies' },
  );
export type PlanAmendInput = z.infer<typeof planAmendInputSchema>;

export const crFilesRefreshInputSchema = z.object({ changeRequestId, reason });

export const CR_ACT_TOOL_INPUTS = {
  reconcile_cr: reconcileCrInputSchema,
  retry_step: retryStepInputSchema,
  resume_cr: resumeCrInputSchema,
  start_ready_draft: startReadyDraftInputSchema,
  unblock_cr: unblockCrInputSchema,
  skip_step: skipStepInputSchema,
  plan_amend: planAmendInputSchema,
  cr_files_refresh: crFilesRefreshInputSchema,
} as const;

export type CrActToolName = keyof typeof CR_ACT_TOOL_INPUTS;
export type CrActToolInput<T extends CrActToolName> = z.infer<(typeof CR_ACT_TOOL_INPUTS)[T]>;

// ── Results ─────────────────────────────────────────────────────────────────

// What an act tool did when the policy let it act alone.
// - `done`: it took effect now;
// - `reused`: this execution had already taken effect, nothing was done again;
// - `refused`: the service, checking again under its own lock, said no; nothing was done;
// - `failed`: the service tried and it did not take effect (its log row says why).
export const actedResultSchema = z.object({
  status: z.enum(['done', 'reused', 'refused', 'failed']),
  decision: z.literal('alone'),
  // Why the policy let it act alone.
  policy: z.string(),
  says: z.string(),
  changeRequestId,
  // The execution it ran under, on its audit line.
  executionId: z.string(),
  // The service's own answer.
  output: z.unknown(),
});
export type ActedResult = z.infer<typeof actedResultSchema>;

// Every act tool answers one of the two: it acted, or it needs a person's approval (with why the
// policy did not let it act alone, beside the request's own fields).
export const actToolResultSchema = z.union([
  actedResultSchema,
  needsApprovalResultSchema.extend({ policy: z.string() }),
]);
export type ActToolResult = z.infer<typeof actToolResultSchema>;

// A tool with a `mode` (`unblock_cr`, `next_to_run`): a read answers at once, with the policy's word
// and the service's answer; an act answers as every act tool does.
export const readOrActResultSchema = z.union([
  z.object({
    status: z.literal('read'),
    // Why the read needed no approval.
    policy: z.string(),
    // The service's answer (`unblockResultSchema`, `nextToRunResultSchema`).
    result: z.unknown(),
  }),
  actToolResultSchema,
]);
export type ReadOrActResult = z.infer<typeof readOrActResultSchema>;

export const CR_ACT_TOOL_RESULTS = {
  reconcile_cr: actToolResultSchema,
  retry_step: actToolResultSchema,
  resume_cr: actToolResultSchema,
  start_ready_draft: actToolResultSchema,
  unblock_cr: readOrActResultSchema,
  skip_step: actToolResultSchema,
} as const;
