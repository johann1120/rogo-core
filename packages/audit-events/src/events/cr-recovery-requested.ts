// `cr.recovery_requested` — someone asked for a change request's workflow to be recovered
// (rogo-mvp `_plans/change-request-agent-interface.md` 4.4, 0.11.0): a run that cannot replay its
// history terminated and the change request cancelled or restarted, or the worker restarted for a
// step no worker picked up. Written by `recover_cr`'s operation on every answer it gives — done,
// a repeat of an execution already done, or refused with why — with the act's `agent` context
// when an agent asked.

import { z } from 'zod';

import { agentActionSchema } from '../agent-action.js';
import { auditEnvelopeSchema } from '../envelope.js';

export const crRecoveryRequestedPayloadSchema = z.object({
  // What was asked: terminate the run then cancel, terminate then restart, restart the worker,
  // restart a change request that ended failed (`restart_failed`: no longer written — that restart
  // is a `redo` from the first step now — but kept so the lines already written still parse), or
  // redo one from a step (its open run terminated first; rogo-mvp
  // `_plans/one-redo-always-available.md`).
  kind: z.enum([
    'terminate_and_cancel',
    'terminate_and_restart',
    'restart_worker',
    'restart_failed',
    'redo',
  ]),
  // The cause it was asked for, as the in-flight view names it; `failed` for `restart_failed` (history),
  // `redo` for a redo (a person's pick, whatever the change request's state).
  cause: z.enum(['cannot_replay', 'not_picked_up', 'failed', 'redo']),
  // The workflow run the request named; null when it named none.
  runId: z.string().min(1).nullable(),
  // Who asked: a person's subject or a system's `system:<id>`.
  by: z.string().min(1),
  // What came of it: `done` now, `reused` (a repeat of an execution already done), `refused`.
  result: z.enum(['done', 'reused', 'refused']),
  // The refusal's code (`STALE`, `NO_CAUSE`, `RATE_LIMITED`, …); null unless refused.
  refusal: z.string().min(1).max(64).nullable(),
  agent: agentActionSchema.optional(),
});
export type CrRecoveryRequestedPayload = z.infer<typeof crRecoveryRequestedPayloadSchema>;

export const crRecoveryRequestedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.recovery_requested'),
  payload: crRecoveryRequestedPayloadSchema,
});
export type CrRecoveryRequestedEvent = z.infer<typeof crRecoveryRequestedSchema>;
