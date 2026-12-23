// `cr.control_requested` — someone paused, resumed, cancelled or overrode a review of a
// change request (§4, 1.2a). Emitted where the signal is sent, so every caller is covered:
// the routes with the person, the frozen operator's automatic resume as `system:operator`.
// 0.10.0: an agent's act carries its `agent` context (rogo-mvp
// `_plans/change-request-agent-interface.md` 2.7).

import { crFindingDecisionSchema } from '@rogo/api-schemas';
import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';
import { PERSON_TEXT_MAX } from '../limits.js';

const controlSchema = z.object({
  action: z.enum(['pause', 'resume', 'cancel', 'override_review']),
  // Who asked: a person's subject, a system's `system:<name>`, or `system:operator`.
  by: z.string().min(1),
  reason: z.string().max(PERSON_TEXT_MAX).optional(),
  agent: agentActionSchema.optional(),
});
export const crControlRequestedPayloadSchema = z.discriminatedUnion('action', [
  controlSchema,
  controlSchema.extend({
    action: z.literal('decide_finding'),
    generation: z.number().int().nonnegative(),
    parkId: z.string().min(1),
    inputId: z.string().min(1),
    ...crFindingDecisionSchema.shape,
  }),
]);
export type CrControlRequestedPayload = z.infer<typeof crControlRequestedPayloadSchema>;

export const crControlRequestedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.control_requested'),
  payload: crControlRequestedPayloadSchema,
});
export type CrControlRequestedEvent = z.infer<typeof crControlRequestedSchema>;
