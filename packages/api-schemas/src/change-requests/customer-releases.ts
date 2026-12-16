import { z } from 'zod';

export const customerReleaseMarkSchema = z.object({
  commit: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[0-9a-f]{40}$/),
});
export type CustomerReleaseMark = z.infer<typeof customerReleaseMarkSchema>;

export const customerReleaseSchema = z.object({
  id: z.string(),
  repositoryId: z.string(),
  commit: z.string(),
  source: z.string(),
  by: z.string(),
  at: z.string(),
});
export type CustomerReleaseRecord = z.infer<typeof customerReleaseSchema>;
