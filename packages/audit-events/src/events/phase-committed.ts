// `phase.committed` — a plan phase's commit (§4, 1.8b). `files`, `additions` and `deletions`
// are the phase's own range; the scope fields are CUMULATIVE — the containment verdict is
// computed on the change request's whole diff against its target branch, so a later phase
// repeats an earlier one's out-of-scope paths.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const phaseCommittedPayloadSchema = z.object({
  phaseId: z.string().min(1),
  commitSha: z.string().min(1),
  files: z.array(z.string().min(1)).max(100),
  filesTotal: z.number().int().nonnegative(),
  additions: z.number().int().nonnegative(),
  deletions: z.number().int().nonnegative(),
  // Cumulative over the CR: the paths outside the declared scope, the areas it reached that
  // the plan did not name, and the coherence breaches.
  outOfScope: z.array(z.string().min(1)).max(50),
  outOfScopeTotal: z.number().int().nonnegative(),
  unexpectedAreas: z.array(z.string().min(1)).max(20),
  coherenceBreaches: z.number().int().nonnegative(),
  truncated: z.boolean().optional(),
});
export type PhaseCommittedPayload = z.infer<typeof phaseCommittedPayloadSchema>;

export const phaseCommittedSchema = auditEnvelopeSchema.extend({
  type: z.literal('phase.committed'),
  payload: phaseCommittedPayloadSchema,
});
export type PhaseCommittedEvent = z.infer<typeof phaseCommittedSchema>;
