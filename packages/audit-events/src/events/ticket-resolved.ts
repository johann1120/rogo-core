// `ticket.resolved` — the ticket `ticket.opened` announced was answered.
// Emitted only for a resolve that actually happened (the compare-and-set
// won); a cancelled ticket is `ticket.cancelled`.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { PERSON_TEXT_MAX } from '../limits.js';

export const ticketResolvedPayloadSchema = z.object({
  ticketId: z.string().min(1),
  // The pipeline's ticket outcome vocabulary (`approved`, `rejected`, …),
  // kept as a string so a new outcome never quarantines a line.
  outcome: z.string().min(1),
  openForMs: z.number().int().nonnegative(),
  // Who answered (0.5.0): the person's subject, absent when the ticket names nobody.
  resolvedBy: z.string().min(1).optional(),
  // What they wrote with the answer, scrubbed and capped (0.5.0) — "what did a person have
  // to do by hand" cannot be answered without it.
  comment: z.string().max(PERSON_TEXT_MAX).optional(),
});
export type TicketResolvedPayload = z.infer<typeof ticketResolvedPayloadSchema>;

export const ticketResolvedSchema = auditEnvelopeSchema.extend({
  type: z.literal('ticket.resolved'),
  payload: ticketResolvedPayloadSchema,
});
export type TicketResolvedEvent = z.infer<typeof ticketResolvedSchema>;
