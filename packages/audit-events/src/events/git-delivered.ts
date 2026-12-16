// `git.delivered` — a step's work reached the change request's branch (§4, 1.8a): the head
// it started from, the commit it delivered, and the files it touched (paths only, capped).

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const gitDeliveredPayloadSchema = z.object({
  headAtStart: z.string().min(1).optional(),
  deliveredSha: z.string().min(1).optional(),
  files: z.array(z.string().min(1)).max(100),
  filesTotal: z.number().int().nonnegative(),
  truncated: z.boolean().optional(),
});
export type GitDeliveredPayload = z.infer<typeof gitDeliveredPayloadSchema>;

export const gitDeliveredSchema = auditEnvelopeSchema.extend({
  type: z.literal('git.delivered'),
  payload: gitDeliveredPayloadSchema,
});
export type GitDeliveredEvent = z.infer<typeof gitDeliveredSchema>;
