// `cr.reconcile_requested` — someone asked for a change request's pending tickets, or one ticket,
// to be reconciled against what is committed (rogo-mvp `_plans/change-request-agent-interface.md`
// 2.7, 0.10.0). Written when an act asks for it, with the act's `agent` context; the timer, the
// push webhook and the inline resolve paths reconcile without a line — they are the machinery,
// not a decision anyone made.

import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';

export const crReconcileRequestedPayloadSchema = z.object({
  // Who asked: a person's subject or a system's `system:<id>`.
  by: z.string().min(1),
  // Whether the worktree was fast-forwarded from origin first.
  sync: z.boolean(),
  // The pending tickets evaluated, and how many of them resolved.
  scanned: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  agent: agentActionSchema.optional(),
});
export type CrReconcileRequestedPayload = z.infer<typeof crReconcileRequestedPayloadSchema>;

export const crReconcileRequestedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.reconcile_requested'),
  payload: crReconcileRequestedPayloadSchema,
});
export type CrReconcileRequestedEvent = z.infer<typeof crReconcileRequestedSchema>;
