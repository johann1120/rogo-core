// `ask.judged` — a run's ask of the person, through its judge (rogo-mvp
// `_plans/mvp-rework/05-asking-the-person.md`, "Audit"): each item's call — asked, handed back to
// the run (`decide` / `unclear`), asked over the judge (`overruled`) or let through unchecked —
// and how the judge answered. Emitted at every `ask_person` call that passed the rules, best-effort;
// `askId` is absent when every item was handed back and nothing was asked.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// The most items one ask carries (`PERSON_ASK_MAX_ITEMS` in the api's schemas).
export const ASK_JUDGED_ITEMS_MAX = 5;

export const askJudgedItemSchema = z.object({
  itemId: z.string().min(1),
  kind: z.enum(['question', 'task']),
  // `ask` | `decide` | `unclear` | `overruled` | `not_checked` — a string, so a new call never
  // quarantines a line.
  verdict: z.string().min(1),
});

export const askJudgedPayloadSchema = z.object({
  askId: z.string().min(1).optional(),
  stepKey: z.string().min(1),
  items: z.array(askJudgedItemSchema).max(ASK_JUDGED_ITEMS_MAX),
  judge: z.object({
    // `judged` | `not_checked`.
    status: z.string().min(1),
    model: z.string().min(1).optional(),
    tries: z.number().int().nonnegative(),
    // Why it is not checked: `no_judge`, `unavailable`, `failed`.
    reason: z.string().min(1).optional(),
  }),
  // Items that went to the person, and items handed back to the run.
  asked: z.number().int().nonnegative(),
  handedBack: z.number().int().nonnegative(),
});
export type AskJudgedPayload = z.infer<typeof askJudgedPayloadSchema>;

export const askJudgedSchema = auditEnvelopeSchema.extend({
  type: z.literal('ask.judged'),
  payload: askJudgedPayloadSchema,
});
export type AskJudgedEvent = z.infer<typeof askJudgedSchema>;
