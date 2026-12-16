// `review.decided` — a reviewer's verdict was delivered (§4, 1.4): an agent's, a hosted
// session's, or a person's committed verdict. Emitted for every reviewer delivery, beside
// the engine's review assessment.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { MODEL_TEXT_MAX } from '../limits.js';

export const reviewDecidedPayloadSchema = z.object({
  verdict: z.enum(['approve', 'reject']),
  // How the verdict arrived: an unattended run, a hosted session a person steered, or a
  // verdict committed from the person's own editor. Not who "wrote" it.
  by: z.enum(['headless', 'hosted_session', 'committed']),
  cycle: z.number().int().positive().optional(),
  // The producer's activity type, where the engine knows it.
  reviewedActivityType: z.string().min(1).optional(),
  commentCount: z.number().int().nonnegative(),
  evidenceCount: z.number().int().nonnegative(),
  reason: z.string().max(MODEL_TEXT_MAX).optional(),
  // 0.15.0 — what the verdict said of its producers' obligations (rogo-mvp
  // `_plans/in-session-doer-validation.md`, 10.1): its `upstreamConformance` rows confirmed,
  // confirmed with no reason, and disputed. For a panel's consolidator, also the members'
  // disputes its own rows confirm — each one a dispute it overruled. Absent for a review that
  // attests nothing, and on a line written before 0.15.0.
  attestations: z
    .object({
      confirmed: z.number().int().nonnegative(),
      confirmedWithoutReason: z.number().int().nonnegative(),
      disputed: z.number().int().nonnegative(),
      memberDisputesConfirmed: z.number().int().nonnegative().optional(),
    })
    .optional(),
});
export type ReviewDecidedPayload = z.infer<typeof reviewDecidedPayloadSchema>;

export const reviewDecidedSchema = auditEnvelopeSchema.extend({
  type: z.literal('review.decided'),
  payload: reviewDecidedPayloadSchema,
});
export type ReviewDecidedEvent = z.infer<typeof reviewDecidedSchema>;
