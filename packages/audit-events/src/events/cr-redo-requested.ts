// `cr.redo_requested` — a person sent a change request back to an earlier step (§4, 1.2b),
// with what they asked for. The next attempt of that step says `trigger: redo`.
// 0.10.0: an agent's act carries its `agent` context (rogo-mvp
// `_plans/change-request-agent-interface.md` 2.7).

import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';
import { PERSON_TEXT_MAX } from '../limits.js';

export const crRedoRequestedPayloadSchema = z.object({
  redoNumber: z.number().int().positive(),
  stepIndex: z.number().int().nonnegative(),
  stepKey: z.string().min(1),
  label: z.string().min(1),
  updateBase: z.boolean(),
  by: z.string().min(1),
  instructions: z.string().max(PERSON_TEXT_MAX).optional(),
  // How long the instructions were before the cap.
  instructionsChars: z.number().int().nonnegative(),
  agent: agentActionSchema.optional(),
});
export type CrRedoRequestedPayload = z.infer<typeof crRedoRequestedPayloadSchema>;

export const crRedoRequestedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.redo_requested'),
  payload: crRedoRequestedPayloadSchema,
});
export type CrRedoRequestedEvent = z.infer<typeof crRedoRequestedSchema>;
