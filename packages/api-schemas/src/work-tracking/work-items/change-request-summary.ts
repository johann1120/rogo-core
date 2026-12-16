import { z } from 'zod';

import {
  crProjectionIdentitySchema,
  crStatusSchema,
} from '../../change-requests/change-request.js';
import { inFlightStateSchema } from '../../dispatch/in-flight/state.js';

// A change request as the work items screens show it: the CR workflow's
// summary, in one read for a whole page.
export const changeRequestSummarySchema = z.object({
  // Null when the CR has no durable state projection: then `unreadable` says why.
  projection: crProjectionIdentitySchema.nullable(),
  // Why the CR cannot be read (no state projection: started on an older workflow
  // version); null for every CR that can. Shown as an error, never hidden.
  unreadable: z.string().nullable(),
  id: z.uuid(),
  number: z.number().int().positive(),
  // `CR-51`. Numbers are per repository: where a work item's CRs span
  // repositories, a reference names the repository too.
  displayNumber: z.string(),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  title: z.string(),
  status: crStatusSchema,
  // Where it is, from the CR workflow's one derivation (stage 3, 6a): a
  // draft's is `queued`; null once it failed or was cancelled.
  state: inFlightStateSchema.nullable(),
  // A person has to act on it: its state is `yours`.
  waitingForYou: z.boolean(),
  prUrl: z.string().nullable(),
  // When it completed; null while open, failed or cancelled.
  completedAt: z.string().nullable(),
  // The metadata row update, distinct from the durable checkpoint timestamp above.
  updatedAt: z.string(),
});
export type ChangeRequestSummary = z.infer<typeof changeRequestSummarySchema>;
