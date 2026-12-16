// `cr.release_requested` — someone released a change request waiting at its stop point into
// implementation (rogo-mvp `_plans/mvp-rework/10-cr-orchestration.md`, 0.16.0): a person's Release,
// or the Dispatcher's own release. Written once the release was admitted and its signal sent, with
// whether a person said release it anyway, the arrival the release names, and the act's `agent`
// context when an agent asked.

import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';

export const crReleaseRequestedPayloadSchema = z.object({
  // Who released it: a person's subject or `system:dispatcher`.
  by: z.string().min(1),
  // A person said release it anyway (an overlap warned).
  acknowledged: z.boolean(),
  // The arrival at the stop point the release is for (`stopEpoch`).
  epoch: z.number().int().nonnegative(),
  // The Dispatcher sent an arrival's release again after an unknown outcome.
  resent: z.boolean().optional(),
  agent: agentActionSchema.optional(),
});
export type CrReleaseRequestedPayload = z.infer<typeof crReleaseRequestedPayloadSchema>;

export const crReleaseRequestedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.release_requested'),
  payload: crReleaseRequestedPayloadSchema,
});
export type CrReleaseRequestedEvent = z.infer<typeof crReleaseRequestedSchema>;
