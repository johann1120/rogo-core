import { z } from 'zod';
import { auditEnvelopeSchema } from '../envelope.js';

export const siteChangePayloadSchema = z.strictObject({
  by: z.uuid(),
  siteId: z.uuid(),
  customerId: z.uuid(),
});
export const siteAddedSchema = auditEnvelopeSchema.extend({
  type: z.literal('site.added'),
  payload: siteChangePayloadSchema,
});
export const siteRemovedSchema = auditEnvelopeSchema.extend({
  type: z.literal('site.removed'),
  payload: siteChangePayloadSchema,
});
