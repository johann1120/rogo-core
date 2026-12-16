// `session.interrupted` — a drive of a session stopped because the process under it went away,
// not because the run failed (rogo-mvp `_plans/mvp-rework/01-session-resume.md`, Decisions 3, 7):
// the worker shut down (`worker_shutdown`), it died hard and the attempt lost its heartbeat
// (`heartbeat`), the drive lost its session lease (`lease_lost`), or the api shut down under a
// hosted session (`shutdown`). The anchor is kept: the next drive resumes it.
//
// The driver emits it as the drive ends; after a hard death nothing in the worker runs, so the next
// drive emits it (`heartbeat`) when it takes over the expired lease of a drive that never ended.
// Subject as `session.resumed`'s.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { sessionSeatSchema } from './session-resumed.js';

export const SESSION_INTERRUPT_CAUSES = [
  'worker_shutdown',
  'heartbeat',
  'lease_lost',
  'shutdown',
] as const;
export const sessionInterruptCauseSchema = z.enum(SESSION_INTERRUPT_CAUSES);

export const sessionInterruptedPayloadSchema = z.object({
  key: z.string().min(1),
  seat: sessionSeatSchema.optional(),
  cause: sessionInterruptCauseSchema,
  // The session the interrupted drive ran; null when it had not started one yet.
  providerSessionId: z.string().min(1).nullable(),
  // The interrupted drive's record (a headless step's); absent on a hosted session.
  activityRecordId: z.string().min(1).optional(),
  // Rogo's tools had accepted the drive's submission before the interruption: the resume asks it
  // to submit the same deliverable again.
  submitted: z.boolean().optional(),
  // What stopped the drive, in words: the interrupting error's message chain, outermost first,
  // bounded by the emitter (rogo-mvp `_plans/cr-diagnosis-finds-the-cause.md` 1.5). Absent on lines
  // written before it existed and when the drive stopped with no error to name.
  reason: z.string().optional(),
});
export type SessionInterruptedPayload = z.infer<typeof sessionInterruptedPayloadSchema>;

export const sessionInterruptedSchema = auditEnvelopeSchema.extend({
  type: z.literal('session.interrupted'),
  payload: sessionInterruptedPayloadSchema,
});
export type SessionInterruptedEvent = z.infer<typeof sessionInterruptedSchema>;
