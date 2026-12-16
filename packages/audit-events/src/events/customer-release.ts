import { z } from 'zod';
import { auditEnvelopeSchema } from '../envelope.js';

export const customerReleaseMarkedPayloadSchema = z.strictObject({
  by: z.string().min(1),
  repositoryId: z.uuid(),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
  source: z.string().min(1),
});
export const customerReleaseMarkedSchema = auditEnvelopeSchema.extend({
  type: z.literal('customer_release.marked'),
  payload: customerReleaseMarkedPayloadSchema,
});
