// `ticket.cancelled` — a ticket that was still open was cancelled (§4, 1.9a): the change
// request moved on without its answer. A cancel that found the ticket already resolved is
// not a fact.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { MODEL_TEXT_MAX } from '../limits.js';

export const ticketCancelledPayloadSchema = z.object({
  ticketId: z.string().min(1),
  reason: z.string().max(MODEL_TEXT_MAX),
  openForMs: z.number().int().nonnegative(),
});
export type TicketCancelledPayload = z.infer<typeof ticketCancelledPayloadSchema>;

export const ticketCancelledSchema = auditEnvelopeSchema.extend({
  type: z.literal('ticket.cancelled'),
  payload: ticketCancelledPayloadSchema,
});
export type TicketCancelledEvent = z.infer<typeof ticketCancelledSchema>;
