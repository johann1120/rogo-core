// A change request's signal (_plans/change-request-agent-interface.md, 5.2–5.4): the watch maps a
// change of cause, or a terminal outcome, to one `cr.signal.*` event, which bot hooks deliver like
// any hooked event. Its data is flat ids, the state, the cause, the suggested tool, an approval
// request when one is pending, and the outcome (ended) or PR (finished). It carries no record
// content (rule.bot-hooks-signed-and-scoped): a bot reads the rest through the links, under the
// guard. Every value is a scalar, so a hook's body carries all of it.

import { z } from 'zod';

import { inFlightStateSchema } from '../../dispatch/in-flight/state.js';
import { crCauseKindSchema } from './cr-facts.js';

export const crSignalTypeSchema = z.enum([
  // A person is asked: a ticket, a parked gate, a capped session, a merge conflict.
  'cr.signal.needs_you',
  // Quiet too long, or paused too long.
  'cr.signal.stuck',
  // A step failed and may be retried.
  'cr.signal.failed',
  // The workflow is not picked up, or cannot replay.
  'cr.signal.stranded',
  // A draft may start: it is ready, or what it waited for ended.
  'cr.signal.ready',
  // The workflow failed or was cancelled (`outcome`).
  'cr.signal.ended',
  // Completed, with its PR when there is one (`prUrl`).
  'cr.signal.finished',
]);
export type CrSignalType = z.infer<typeof crSignalTypeSchema>;

export const crSignalOutcomeSchema = z.enum(['failed', 'cancelled']);
export type CrSignalOutcome = z.infer<typeof crSignalOutcomeSchema>;

// `cr.signal.*`'s data.
export const crSignalDataSchema = z.object({
  // The outbox row the signal was written as.
  signalId: z.uuid(),
  changeRequestId: z.uuid(),
  // The change request's customer, so a hook still finds its scope should the CR be gone.
  customerId: z.uuid(),
  state: inFlightStateSchema,
  // The cause the signal is for (`crCauseSchema`'s kind and key); null on `ended` and `finished`.
  causeKind: crCauseKindSchema.nullable(),
  causeKey: z.string().nullable(),
  // The interface's tool an agent would call next (`crNextActionSchema.tool`).
  suggestedTool: z.string().nullable(),
  // The approval request waiting on a person, when one is; the hook links it as `approvals`.
  approvalRequestId: z.uuid().nullable(),
  // That request's web page, where the operator approves or rejects it; null without one.
  approveUrl: z.string().nullable(),
  // `cr.signal.ended` only.
  outcome: crSignalOutcomeSchema.nullable(),
  // `cr.signal.finished` only, when there is a PR.
  prUrl: z.string().nullable(),
  // A Dispatcher stall's `cr.signal.stuck` only (_plans/dispatcher-keeps-work-moving.md 5.4): the
  // one action a person must take on this root, and what it was decided on (ids and kinds, never
  // record content). Absent on every other signal.
  mergeOrder: z
    .object({
      pairKey: z.string(),
      leftChangeRequestId: z.string(),
      rightChangeRequestId: z.string(),
      firstChangeRequestId: z.string().nullable(),
      degree: z.number().int().min(3).max(5),
    })
    .optional(),
  stall: z
    .object({
      action: z.string(),
      evidence: z.record(z.string(), z.unknown()),
    })
    .optional(),
});
export type CrSignalData = z.infer<typeof crSignalDataSchema>;

// One signal as `recent_signals` and `cr_wait` list it.
export const recentSignalSchema = z.object({
  id: z.uuid(),
  type: crSignalTypeSchema,
  changeRequestId: z.uuid(),
  customerId: z.uuid(),
  // When it was written (ISO), and when it reached `rogo:events`; null while it has not.
  at: z.string(),
  publishedAt: z.string().nullable(),
  data: crSignalDataSchema,
});
export type RecentSignal = z.infer<typeof recentSignalSchema>;
