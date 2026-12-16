// `ready_check.completed` — the "ready for review?" turn of one run, as it ended (rogo-mvp
// `_plans/in-session-doer-validation.md`, Phase 4, 10.1): how many items the turn asked about,
// how many of them `must` obligations, and what the delivered `readyCheck` said of each —
// confirmed (the evidence held), changed (the run fixed the work or the claim), or nothing.
//
// Emitted at delivery from the run's validation record, which keeps every turn the run was SENT
// and the questions it issued, and the delivered payload's `readyCheck`. A run that was never
// asked emits none; a run that never delivers emits none.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// The most refs `changedRefs` names; `changed` beside it is the whole count.
export const READY_CHECK_REFS_MAX = 50;

export const readyCheckCompletedPayloadSchema = z.object({
  contractId: z.string().min(1),
  // Ready turns the run was sent (once, as a rule).
  turns: z.number().int().positive(),
  // Distinct items the turns asked about — obligations, threads, findings, symbols.
  asked: z.number().int().nonnegative(),
  // Of those, the `must` obligations — every one is asked (4.2).
  mustAsked: z.number().int().nonnegative(),
  // What the delivered `readyCheck` said of the items asked.
  confirmed: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  // Asked, and the delivered `readyCheck` names it not at all.
  unanswered: z.number().int().nonnegative(),
  // The items the run said it changed, by ref (`<documentId>#<n>`, a thread or finding id).
  changedRefs: z.array(z.string().min(1)).max(READY_CHECK_REFS_MAX).optional(),
  truncated: z.boolean().optional(),
});
export type ReadyCheckCompletedPayload = z.infer<typeof readyCheckCompletedPayloadSchema>;

export const readyCheckCompletedSchema = auditEnvelopeSchema.extend({
  type: z.literal('ready_check.completed'),
  payload: readyCheckCompletedPayloadSchema,
});
export type ReadyCheckCompletedEvent = z.infer<typeof readyCheckCompletedSchema>;
