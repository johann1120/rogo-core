// `unblock_cr` on the wire (_plans/dispatcher-keeps-work-moving.md, Phase 4, 4.2): for a running
// change request that is stuck or failed — never a person's turn — what to do about it, and, in act
// mode, doing it. The route (`POST /api/change-requests/:id/unblock`), the `unblock_cr` tool and the
// CR page show the service's answer (`Unblock.port.ts`, `UnblockResult`) as it is.
//
// Beside it, who paused a paused change request (`GET /api/change-requests/:id/pause`, 5.3): the
// Dispatcher with its reason and what clears it, or a person — the words `explain_cr` says.

import { z } from 'zod';

export const unblockModeSchema = z.enum(['read', 'act']);
export type UnblockMode = z.infer<typeof unblockModeSchema>;

// `POST /api/change-requests/:id/unblock`. A person's act from the page is the person's own: their
// click is the approval a row that never acts alone needs.
export const unblockBodySchema = z.object({ mode: unblockModeSchema });
export type UnblockBody = z.infer<typeof unblockBodySchema>;

export const unblockClassSchema = z.enum([
  'interrupted',
  'transient',
  'provider_down',
  'submit_rejected',
  'session_capped',
  'base_conflict',
  'quiet',
  'not_picked_up',
  'cannot_replay',
  'gate_exhausted',
  'unknown',
]);
export type UnblockClass = z.infer<typeof unblockClassSchema>;

export const unblockActionSchema = z.enum([
  'resume_interrupted',
  'park_resume',
  'retry_step',
  'retry_with_feedback',
  'resume_session',
  'merge_resolution',
  'reconcile',
  'recover',
  'rerun_step',
  'wait',
  'escalate',
  'none',
]);
export type UnblockAction = z.infer<typeof unblockActionSchema>;

export const unblockOutcomeSchema = z.enum([
  'read',
  'acted',
  'suggested',
  'waiting',
  'escalated',
  'nothing',
  'refused',
  'failed',
  'claimed',
]);
export type UnblockOutcome = z.infer<typeof unblockOutcomeSchema>;

export const unblockHistoryItemSchema = z.object({
  at: z.string(),
  by: z.string(),
  mode: unblockModeSchema,
  action: z.string(),
  outcome: z.enum(['done', 'refused', 'failed', 'pending', 'suggested', 'none']),
  reason: z.string().nullable(),
  stepKey: z.string().nullable(),
  fingerprint: z.string().nullable(),
  next: z.enum(['moved', 'same']).nullable(),
  detail: z.record(z.string(), z.unknown()),
});
export type UnblockHistoryItem = z.infer<typeof unblockHistoryItemSchema>;

export const unblockResultSchema = z.object({
  changeRequestId: z.string(),
  mode: unblockModeSchema,
  at: z.string(),
  // Whether it is `unblock_cr`'s to act on at all: false on a person's turn, a pause, a running
  // change request, a closed one.
  mine: z.boolean(),
  classification: z
    .object({
      class: unblockClassSchema,
      source: z.enum(['rule', 'park', 'failure', 'model']),
      cause: z.string().nullable(),
      fingerprint: z.string().nullable(),
      stepKey: z.string().nullable(),
      spell: z.string().nullable(),
      model: z
        .object({
          purpose: z.string(),
          decisionId: z.string().nullable(),
          model: z.string().nullable(),
          answers: z.record(z.string(), z.string()),
          class: unblockClassSchema.nullable(),
        })
        .nullable(),
    })
    .nullable(),
  row: z.string().nullable(),
  action: unblockActionSchema,
  why: z.string(),
  needsApproval: z.boolean(),
  alone: z.boolean(),
  switchedOn: z.boolean(),
  waitUntil: z.string().nullable(),
  budget: z.object({
    allowance: z.number().nullable(),
    used: z.number(),
    actsThisSpell: z.number(),
    maxActsPerSpell: z.number(),
  }),
  outcome: unblockOutcomeSchema,
  outcomeDetail: z.string().nullable(),
  evidence: z.record(z.string(), z.unknown()),
  history: z.array(unblockHistoryItemSchema),
  entryId: z.string().nullable(),
});
export type UnblockResult = z.infer<typeof unblockResultSchema>;

// `GET /api/change-requests/:id/pause`: who paused it. `by: null` when it is not paused (or waits at
// its stop point, which is no one's pause).
export const crPauseSchema = z.union([
  z.object({
    by: z.literal('dispatcher'),
    // "Paused by the Dispatcher: <reason>." — the words `explain_cr` says.
    says: z.string(),
    reason: z.string(),
    clears: z.string(),
    since: z.string(),
  }),
  z.object({ by: z.literal('person'), says: z.string() }),
  z.object({ by: z.null() }),
]);
export type CrPause = z.infer<typeof crPauseSchema>;
