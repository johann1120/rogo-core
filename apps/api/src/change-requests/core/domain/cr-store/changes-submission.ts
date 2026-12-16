import { crCheckWaiverSchema, crSubmissionBindingSchema } from '@rogo/api-schemas';
import { z } from 'zod';

export const SUBMISSION_CHANGES = [
  z.strictObject({
    kind: z.literal('submissionObserved'),
    binding: crSubmissionBindingSchema,
    checkIds: z.array(z.string().min(1)),
    at: z.iso.datetime(),
  }),
  z.strictObject({
    kind: z.literal('checkWaiverGranted'),
    binding: crSubmissionBindingSchema,
    waiver: crCheckWaiverSchema,
  }),
  z.strictObject({
    kind: z.literal('checkWaiversConsumed'),
    binding: crSubmissionBindingSchema,
    waiverIds: z.array(z.string().min(1)).min(1),
    accepted: z.boolean(),
    at: z.iso.datetime(),
  }),
] as const;
