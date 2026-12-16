// `submit.rejected` — one fact per refused submit tool call.
//
// A headless step delivers by calling its submit tool, and a refused call used
// to leave no durable trace at all. On 2026-09-21 `solution_architect` was
// refused 17 times in one run and 4 in another; the pipeline reported only
// which ceiling the run eventually hit, and every one of those refusals was
// invisible. One rejection is a debugging detail. The RATE across runs is the
// standing signal — "which contracts get rejected most, on which model" is the
// question behind the whole change, and nothing could answer it.
//
// A submit can be refused in two places and BOTH emit this, in one shape, so
// the rate is one number rather than two incompatible half-counts:
//
//   `engine` — the contract's own submit gate (`gateSubmit`). It knows the
//              zod issues, so `issues` is populated and `kind` distinguishes a
//              shape violation from a coherence one.
//   `host`   — the harness SDK refused the call before any handler ran (a
//              required key missing entirely: a raw shape cannot say
//              "required, but accept undefined"). The engine never saw the
//              payload, so only the count and the message the model was shown
//              are known.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// The most obligation ids one rejection names on the line.
export const SUBMIT_OBLIGATION_IDS_MAX = 50;

export const submitRejectionIssueSchema = z.object({
  // Dotted field path (`comments.2.reason`), '' for a whole-payload violation.
  path: z.string(),
  // The zod issue code (`invalid_type`, `too_big`, …) — what makes "was this
  // rejection wholly cosmetic?" answerable at all; a path alone cannot say.
  code: z.string().min(1),
});
export type SubmitRejectionIssue = z.infer<typeof submitRejectionIssueSchema>;

export const submitRejectedPayloadSchema = z.object({
  checks: z
    .array(z.object({ checkId: z.string().min(1), codes: z.array(z.string()) }))
    .max(50)
    .optional(),
  contractId: z.string().min(1),
  submitTool: z.string().min(1),
  layer: z.enum(['engine', 'host']),
  // Only the engine layer can tell these apart; a host refusal is always a
  // shape refusal.
  kind: z.enum(['schema', 'gate']),
  // 1-based, within this activity record — so "the 17th rejection" is a fact
  // and not something a reader has to count.
  attempt: z.number().int().positive(),
  issues: z.array(submitRejectionIssueSchema).default([]),
  // 0.13.0 — the rules the refusal names, each once (rogo-mvp
  // `_plans/design-review-convergence.md`, 1.1): an engine gate refusal's
  // contract rule codes (`unknown_section`, …), a schema refusal's zod issue
  // codes, a host refusal's `host_refused`. What a rate is counted by, where
  // `reason` is prose. Labels, never content: present whatever the capture
  // setting. Absent on a line written before 0.13.0.
  codes: z.array(z.string().min(1)).optional(),
  // 0.15.0 — the obligations the refusal's findings name, each once (rogo-mvp
  // `_plans/in-session-doer-validation.md`, 1.6, 10.1): a doer's answer or a
  // reviewer's attestation the gate caught, by `<documentId>#<n>`. Ids, never
  // content. At most SUBMIT_OBLIGATION_IDS_MAX; `obligationIdsTotal` says how
  // many there were when that cut them. Absent: the refusal named none, or the
  // line was written before 0.15.0.
  obligationIds: z.array(z.string().min(1)).max(SUBMIT_OBLIGATION_IDS_MAX).optional(),
  obligationIdsTotal: z.number().int().nonnegative().optional(),
  // The corrective text the model was actually shown.
  reason: z.string().optional(),
});
export type SubmitRejectedPayload = z.infer<typeof submitRejectedPayloadSchema>;

export const submitRejectedSchema = auditEnvelopeSchema.extend({
  type: z.literal('submit.rejected'),
  payload: submitRejectedPayloadSchema,
});
export type SubmitRejectedEvent = z.infer<typeof submitRejectedSchema>;
