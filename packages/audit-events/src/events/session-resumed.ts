// `session.resumed` — a drive picked a session back up instead of starting fresh (rogo-mvp
// `_plans/mvp-rework/01-session-resume.md`, Decisions 2-3): a headless step's next attempt resuming
// the session an interruption left, or a hosted session reopened on its anchor. Which session (its
// key and the provider's id), the seat a step's session sits in, the record that drove it last, the
// link it resumes on and whether it resumes as a fork (an expired takeover of a harness that forks).
//
// Subject: a step's change request, record, activity type and phase; a feature's session names its
// owner (`ownerFeature`, `ownerId`) instead.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// Where a headless step's session sits: the run's step id (phase, activity type and panel member
// in it), the gate cycle and the member. Absent on a hosted session.
export const sessionSeatSchema = z.object({
  stepId: z.string().min(1),
  phaseId: z.string().min(1).nullable(),
  cycle: z.number().int().positive().nullable(),
  activityType: z.string().min(1),
  member: z.string().min(1).nullable(),
});
export type SessionSeatFact = z.infer<typeof sessionSeatSchema>;

export const sessionResumedPayloadSchema = z.object({
  key: z.string().min(1),
  seat: sessionSeatSchema.optional(),
  providerSessionId: z.string().min(1),
  // The record of the drive before this one; null when the anchor named none.
  previousActivityRecordId: z.string().min(1).nullable(),
  harness: z.string().min(1),
  model: z.string().min(1),
  fork: z.boolean(),
  // How the last drive ended (`interrupted`, `interrupted_submitted`, `idle`, …), when it said;
  // a string, so a new end reason never quarantines a line.
  endReason: z.string().min(1).nullable().optional(),
  trigger: z.string().min(1).optional(),
  fromCycle: z.number().int().positive().nullable().optional(),
});
export type SessionResumedPayload = z.infer<typeof sessionResumedPayloadSchema>;

export const sessionResumedSchema = auditEnvelopeSchema.extend({
  type: z.literal('session.resumed'),
  payload: sessionResumedPayloadSchema,
});
export type SessionResumedEvent = z.infer<typeof sessionResumedSchema>;
