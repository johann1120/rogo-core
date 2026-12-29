// `agent.action_taken` — an agent's act whose service writes no audit line of its own (rogo-mvp
// `_plans/change-request-agent-interface.md` 2.7, 0.12.0): the act tools' mechanism writes this one
// line after the act — alone or approved — so every act is on the record with its `agent` context.
// A service that already carries the `agent` context on its own line (`cr.control_requested`,
// `cr.redo_requested`, `cr.reconcile_requested`, `cr.recovery_requested`) gets no second line: one
// act is one line.

import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';

export const agentActionTakenPayloadSchema = z.object({
  // The interface's tool name, as `agent.tool` has it.
  tool: z.string().min(1).max(64),
  // What it acted on: a change request or a work item, by id.
  subject: z.object({
    kind: z.enum([
      'change_request',
      'work_item',
      'conversation',
      'product',
      'project',
      'feature',
      'area',
      'idea',
      'customer',
    ]),
    id: z.string().min(1),
  }),
  agent: agentActionSchema,
});
export type AgentActionTakenPayload = z.infer<typeof agentActionTakenPayloadSchema>;

export const agentActionTakenSchema = auditEnvelopeSchema.extend({
  type: z.literal('agent.action_taken'),
  payload: agentActionTakenPayloadSchema,
});
export type AgentActionTakenEvent = z.infer<typeof agentActionTakenSchema>;
