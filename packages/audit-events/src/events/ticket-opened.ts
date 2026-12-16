// `ticket.opened` — an interactive step handed the work to a person or a
// hosted session. The workflow parks on a condition while a ticket is open
// and no activity runs, so without this pair the record could not see the
// steps a person does. `subject.activityRecordId` is the record that opened
// the ticket — the same id the step's later `gate.decided` carries.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// `ask` (0.16.0): a run asked the person (rogo-mvp `_plans/mvp-rework/05-asking-the-person.md`).
export const ticketKindSchema = z.enum(['human', 'auto_session', 'user_session', 'ask']);
export type TicketKind = z.infer<typeof ticketKindSchema>;

export const ticketOpenedPayloadSchema = z.object({
  ticketId: z.string().min(1),
  kind: ticketKindSchema,
  // The workflow step key the ticket was opened for; null when the caller
  // had none (a pre-step-key ticket).
  stepKey: z.string().min(1).nullable(),
});
export type TicketOpenedPayload = z.infer<typeof ticketOpenedPayloadSchema>;

export const ticketOpenedSchema = auditEnvelopeSchema.extend({
  type: z.literal('ticket.opened'),
  payload: ticketOpenedPayloadSchema,
});
export type TicketOpenedEvent = z.infer<typeof ticketOpenedSchema>;
