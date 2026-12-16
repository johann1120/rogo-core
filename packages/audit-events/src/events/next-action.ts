// `next_action.acted` / `next_action.refused` — one act through the next-actions feature (rogo-mvp
// `_docs/features/next-actions.md`, `_plans/next-actions.md` 1.2, 0.17.0): the subject it was on,
// the version it was offered on, the kind, who acted, and — on a refusal — why, by code. An agent's
// act carries its `agent` context. A subject whose operation already writes its own line
// (`cr.control_requested`) writes it too: this line is the feature's, that one the domain's.

import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';

const nextActionHead = {
  // The subject: its registered type (`park`, `ticket`, …), its id, and the version acted on.
  subject: z.object({
    type: z.string().min(1).max(64),
    id: z.string().min(1).max(256),
    version: z.string().min(1).max(256),
  }),
  // The action kind (`resume`, `override`, `redo`, …).
  kind: z.string().min(1).max(64),
  // Who acted: a person's subject, `system:<id>`, or a person through a model (`via:…`).
  by: z.string().min(1),
  agent: agentActionSchema.optional(),
};

export const nextActionActedPayloadSchema = z.object(nextActionHead);
export type NextActionActedPayload = z.infer<typeof nextActionActedPayloadSchema>;

export const nextActionRefusedPayloadSchema = z.object({
  ...nextActionHead,
  // The refusal's code (`stale`, `not_offered`, `gone`, `caller`, `invalid_args`, `rule`,
  // `refused_by_domain`) and its sentence.
  code: z.string().min(1).max(64),
  reason: z.string().min(1).max(2000),
});
export type NextActionRefusedPayload = z.infer<typeof nextActionRefusedPayloadSchema>;

export const nextActionActedSchema = auditEnvelopeSchema.extend({
  type: z.literal('next_action.acted'),
  payload: nextActionActedPayloadSchema,
});
export type NextActionActedEvent = z.infer<typeof nextActionActedSchema>;

export const nextActionRefusedSchema = auditEnvelopeSchema.extend({
  type: z.literal('next_action.refused'),
  payload: nextActionRefusedPayloadSchema,
});
export type NextActionRefusedEvent = z.infer<typeof nextActionRefusedSchema>;
