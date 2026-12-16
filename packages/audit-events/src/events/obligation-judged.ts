// `obligation.judged` — one round of the independent obligation judge inside a doer's session
// (rogo-mvp `_plans/in-session-doer-validation.md`, 5.6, 10.1): which obligations the judge said
// the cited work supports, contradicts or leaves unsupported; what the doer did about each call
// it was, or would have been, told (fixed the answer, replied to the judge, or neither); and the
// answers the round could not judge or whose finding a follow-up bound dropped.
//
// Emitted at delivery, one per round, from the run's validation record — the server-owned record
// the judge check writes on the draft. Delivery is where that record is final: a round the worker
// died in is closed `not_checked` (`interrupted`) first, and what the doer finally delivered is
// what says whether a call was fixed. A run that never delivers emits none.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// The most obligation ids one list of a round names; the counts beside the lists are whole.
export const JUDGED_OBLIGATIONS_MAX = 50;

// What the doer did about a `contradicts` / `unsupported` call:
//   fixed    — the answer it delivered is not the one judged (a later round judged another
//              answer, or the delivered one differs);
//   answered — it replied to the judge (`judgeReply`) on that round's call;
//   none     — neither.
export const JUDGE_REPLY_OUTCOMES = ['fixed', 'answered', 'none'] as const;
export const judgeReplyOutcomeSchema = z.enum(JUDGE_REPLY_OUTCOMES);
export type JudgeReplyOutcome = z.infer<typeof judgeReplyOutcomeSchema>;

const obligationIdSchema = z.string().min(1);

export const judgedCallSchema = z.object({
  obligationId: obligationIdSchema,
  reply: judgeReplyOutcomeSchema,
});
export type JudgedCall = z.infer<typeof judgedCallSchema>;

export const judgedNotCheckedSchema = z.object({
  obligationId: obligationIdSchema,
  // Why there was no call (`timeout`, `no_independent_model`, `round_cap`, `interrupted`, …) —
  // a string, so a new reason never quarantines a line.
  reason: z.string().min(1).optional(),
});

export const judgedDroppedSchema = z.object({
  obligationId: obligationIdSchema,
  // The call the doer was never told.
  call: z.enum(['contradicts', 'unsupported']).optional(),
  // The bound that dropped it: `host` or `runner`.
  bound: z.string().min(1).optional(),
  reply: judgeReplyOutcomeSchema,
});

export const obligationJudgedPayloadSchema = z.object({
  contractId: z.string().min(1),
  round: z.number().int().positive(),
  // Judge calls the round made.
  calls: z.number().int().nonnegative(),
  // Whether the round's finding reached the doer; absent when it found nothing to tell.
  exchange: z.enum(['sent', 'dropped']).optional(),
  // The round never finished on its own: closed at delivery, its open answers `not_checked`.
  interrupted: z.boolean().optional(),
  counts: z.object({
    supports: z.number().int().nonnegative(),
    contradicts: z.number().int().nonnegative(),
    unsupported: z.number().int().nonnegative(),
    notChecked: z.number().int().nonnegative(),
    dropped: z.number().int().nonnegative(),
  }),
  supports: z.array(obligationIdSchema).max(JUDGED_OBLIGATIONS_MAX),
  contradicts: z.array(judgedCallSchema).max(JUDGED_OBLIGATIONS_MAX),
  unsupported: z.array(judgedCallSchema).max(JUDGED_OBLIGATIONS_MAX),
  notChecked: z.array(judgedNotCheckedSchema).max(JUDGED_OBLIGATIONS_MAX),
  dropped: z.array(judgedDroppedSchema).max(JUDGED_OBLIGATIONS_MAX),
  truncated: z.boolean().optional(),
});
export type ObligationJudgedPayload = z.infer<typeof obligationJudgedPayloadSchema>;

export const obligationJudgedSchema = auditEnvelopeSchema.extend({
  type: z.literal('obligation.judged'),
  payload: obligationJudgedPayloadSchema,
});
export type ObligationJudgedEvent = z.infer<typeof obligationJudgedSchema>;
