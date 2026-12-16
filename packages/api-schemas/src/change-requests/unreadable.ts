// A change request a list cannot place: it has no durable state projection (one
// stranded on an older workflow version). Lists leave it out of their rows and name
// it here instead, so a page shows it as an error rather than failing or hiding it.

import { z } from 'zod';

export const unreadableChangeRequestSchema = z.object({
  id: z.uuid(),
  number: z.number().int(),
  displayNumber: z.string(),
  title: z.string(),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  // Why it cannot be read, in a person's words.
  reason: z.string(),
});
export type UnreadableChangeRequest = z.infer<typeof unreadableChangeRequestSchema>;
