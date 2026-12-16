// `activity.started` — a Temporal activity attempt began. Emitted by the
// worker's audit interceptor before the activity function runs, so it exists
// even when the function never returns. `subject.activityRecordId` is always
// present: it is derived from the Temporal identity, never read from the
// activity's arguments.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { temporalIdentitySchema } from '../subject.js';

export const activityStartedPayloadSchema = z.object({
  temporal: temporalIdentitySchema,
  // The Temporal activity function name (`executeActivity`, `setCrStatus`, …).
  activityFn: z.string().min(1),
});
export type ActivityStartedPayload = z.infer<typeof activityStartedPayloadSchema>;

export const activityStartedSchema = auditEnvelopeSchema.extend({
  type: z.literal('activity.started'),
  payload: activityStartedPayloadSchema,
});
export type ActivityStartedEvent = z.infer<typeof activityStartedSchema>;
