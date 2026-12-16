// What an agent's act carries onto the record (rogo-mvp `_plans/change-request-agent-interface.md`
// 2.7, 0.10.0): the tool it called, whether the policy let it act alone or a person approved it,
// its reason, the System that asked, the person who approved, the approval request and the
// execution it ran under, and what came of it.
//
// It is an OPTIONAL `agent` object on the facts an act already writes (`cr.control_requested`,
// `cr.redo_requested`, `cr.reconcile_requested`), never a fact of its own beside them: one act is
// one line, and a reader counting redos or control actions counts each once. Optional, so every
// line written before it still parses — the fixtures prove it. An act whose service writes no line
// of its own is written as `agent.action_taken` (0.12.0), its one line.
//
// 0.16.0 — a person acting through a model (rogo-mvp `_plans/mvp-rework/11-rogo-toolsets.md`):
// `requestedBy` may be `via:<conversationId>:<sub>` or `via:editor:<client>:<sub>`, and the
// optional `via` says which conversation and model, or which editor. Optional: every line before
// it parses unchanged.

import { z } from 'zod';

import { MODEL_TEXT_MAX } from './limits.js';

// How the person reached the tool: a conversation and the session's model (null when it was not
// known), or their own editor.
export const agentActionViaSchema = z.union([
  z.object({ conversationId: z.string().min(1), model: z.string().min(1).nullable() }),
  z.object({ editor: z.enum(['claude_code', 'codex']) }),
]);
export type AgentActionVia = z.infer<typeof agentActionViaSchema>;

export const agentActionSchema = z.object({
  // The interface's tool name: `retry_step`, `redo_from_step`, `pause_cr`, …
  tool: z.string().min(1).max(64),
  access: z.enum(['full', 'confined']).optional(),
  // `alone`: the policy let the agent act; `approval`: a person approved the stored request.
  decision: z.enum(['alone', 'approval']),
  // The agent's reason, scrubbed and capped as a model's text.
  reason: z.string().max(MODEL_TEXT_MAX),
  // Who asked: a System, `system:<id>`; or a person through a model, `via:<conversationId>:<sub>`
  // or `via:editor:<client>:<sub>` (0.17.0).
  requestedBy: z.string().min(1),
  // The person who approved: their subject; null on an act alone.
  approvedBy: z.string().min(1).nullable(),
  // The approval request; null on an act alone.
  requestId: z.string().min(1).nullable(),
  // The durable execution id the mutation ran under, so a repeat finds its outcome.
  executionId: z.string().min(1).nullable(),
  // `done`: the act took effect now; `reused`: a repeat of an execution already done, nothing
  // sent again; `refused` / `failed`: written by a caller that records a refusal or a failure.
  outcome: z.enum(['done', 'reused', 'refused', 'failed']),
  // A person through a model (0.17.0): the conversation and its model, or the editor.
  via: agentActionViaSchema.optional(),
});
export type AgentAction = z.infer<typeof agentActionSchema>;
