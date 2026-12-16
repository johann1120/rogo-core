// `agent.trace` — what one agent session on a change request did with its turns and tools
// (§4, 1.7): totals, per tool, and the turns that erred. Emitted by the trace capture seam
// for a run that has a change request; the turn-by-turn log is content, not a fact.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const agentTraceToolSchema = z.object({
  name: z.string().min(1),
  calls: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  // Only where the harness gives per-call timing.
  durationMs: z.number().int().nonnegative().optional(),
});

export const agentTraceErrorTurnSchema = z.object({
  i: z.number().int().positive(),
  at: z.iso.datetime(),
  tool: z.string().min(1).optional(),
});

export const agentTracePayloadSchema = z.object({
  sessionId: z.string().min(1),
  harness: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  turns: z.number().int().nonnegative(),
  toolCalls: z.number().int().nonnegative(),
  toolErrors: z.number().int().nonnegative(),
  upstreamRetries: z.number().int().nonnegative().optional(),
  byTool: z.array(agentTraceToolSchema).max(40),
  byToolTotal: z.number().int().nonnegative(),
  errorTurns: z.array(agentTraceErrorTurnSchema).max(20),
  errorTurnsTotal: z.number().int().nonnegative(),
  truncated: z.boolean().optional(),
});
export type AgentTracePayload = z.infer<typeof agentTracePayloadSchema>;

export const agentTraceSchema = auditEnvelopeSchema.extend({
  type: z.literal('agent.trace'),
  payload: agentTracePayloadSchema,
});
export type AgentTraceEvent = z.infer<typeof agentTraceSchema>;
