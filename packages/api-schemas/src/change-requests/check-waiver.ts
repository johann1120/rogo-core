import { z } from 'zod';

export const crSubmissionBindingSchema = z.strictObject({
  recordId: z.string().min(1),
  attemptNumber: z.number().int().positive(),
  contractId: z.string().min(1),
  candidateDigest: z.string().min(1),
  factsDigest: z.string().min(1),
});
export const crCheckWaiverSchema = z.strictObject({
  id: z.string().min(1),
  checkId: z.string().min(1),
  evidenceId: z.string().min(1),
  by: z.string().min(1),
  reason: z.string().trim().min(1).max(4000),
  grantedAt: z.iso.datetime(),
  consumedAt: z.iso.datetime().nullable(),
});
export type CrSubmissionBinding = z.infer<typeof crSubmissionBindingSchema>;
export type CrCheckWaiver = z.infer<typeof crCheckWaiverSchema>;
