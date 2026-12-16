// `cr.stepped_in` — a person stepped into a running headless step, or asked a copy of it (rogo-mvp
// `_plans/mvp-rework/04-join-any-session.md`, "Audit and run audit"). One fact per thing that
// happened to one step-in, named by `event`:
//
//   requested   a person asked the run to stop at its next boundary (api)
//   stopped     the run stopped there; the record closed `stepped_in` (worker)
//   too_late    the run delivered or failed first (worker)
//   withdrawn   the person took the request back before the run stopped (api)
//   carried_on  the person carried the stopped run on, with or without words (api)
//   superseded  the change request moved past the step-in: a redo, a cancel, a failure, or a gate
//               that ended without running the carried-on slot (api)
//   copy_opened a fork of the run's session opened for the person; the run untouched (api)
//   note_sent   a note from that copy went to the running run (api); or, with no step-in
//               (`stepInId` and `mode` absent), a note from whoever manages the change request —
//               an agent through `note_to_run`, or Rogo when a step was skipped (api)
//
// Subject: the change request, the stepped-into record and its activity type (and phase).

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const STEPPED_IN_EVENTS = [
  'requested',
  'stopped',
  'too_late',
  'withdrawn',
  'carried_on',
  'superseded',
  'copy_opened',
  'note_sent',
] as const;

export const crSteppedInPayloadSchema = z.object({
  event: z.enum(STEPPED_IN_EVENTS),
  // Absent on a `note_sent` sent with no step-in (`note_to_run`).
  stepInId: z.string().min(1).optional(),
  mode: z.enum(['steer', 'copy']).optional(),
  // The person's `sub` for a step-in (always a person's); for a note with no step-in, the caller's
  // actor id (`system:<id>`, a person's `sub`, or `rogo`).
  by: z.string().min(1),
  activityRecordId: z.string().min(1),
  // `stopped`: from the request to the stop.
  stopWaitMs: z.number().int().nonnegative().optional(),
  // A carried-on run's: whether it resumed the stopped session (false: it started fresh).
  resumed: z.boolean().optional(),
});
export type CrSteppedInPayload = z.infer<typeof crSteppedInPayloadSchema>;

export const crSteppedInSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.stepped_in'),
  payload: crSteppedInPayloadSchema,
});
export type CrSteppedInEvent = z.infer<typeof crSteppedInSchema>;
