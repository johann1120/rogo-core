import { z } from 'zod';

// A run asking the person (_plans/mvp-rework/05-asking-the-person.md): one shape for a question
// and a task. A question is intake's (`cr-intake/proposal.ts`) plus the assessment's `context`; a
// task is something only the person can do — a credential, a machine, an outside system — with
// what it is for, the exact steps and what to tell back.

export const personAskOptionSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().min(1).max(120),
  // What choosing it changes.
  detail: z.string().max(400),
  recommended: z.boolean().optional(),
  // Why it is recommended; required on the recommended option.
  reason: z.string().max(400).optional(),
});
export type PersonAskOption = z.infer<typeof personAskOptionSchema>;

export const personAskQuestionSchema = z.object({
  kind: z.literal('question'),
  id: z.string().min(1).max(40),
  question: z.string().min(1).max(300),
  // Why it matters.
  why: z.string().max(500),
  // What the answer changes.
  affects: z.array(z.string().min(1).max(60)).min(1),
  // Where it comes from: a path and line, a section of a document.
  location: z.string().max(500).optional(),
  // What the run read that leaves the choice open.
  context: z.string().max(500).optional(),
  options: z.array(personAskOptionSchema).min(2).max(4),
});
export type PersonAskQuestion = z.infer<typeof personAskQuestionSchema>;

export const personAskTaskSchema = z.object({
  kind: z.literal('task'),
  id: z.string().min(1).max(40),
  // What to do.
  task: z.string().min(1).max(300),
  // What it is for.
  purpose: z.string().max(500),
  // Exact commands or instructions, in order.
  steps: z.array(z.string().max(500)).min(1).max(10),
  // What to tell back.
  expect: z.string().max(500),
  location: z.string().max(500).optional(),
});
export type PersonAskTask = z.infer<typeof personAskTaskSchema>;

export const personAskItemSchema = z.discriminatedUnion('kind', [
  personAskQuestionSchema,
  personAskTaskSchema,
]);
export type PersonAskItem = z.infer<typeof personAskItemSchema>;

// A run's reply to the judge for an item it handed back earlier in the run.
export const personAskJudgeReplySchema = z.object({
  itemId: z.string().min(1).max(40),
  reply: z.string().min(1).max(500),
});
export type PersonAskJudgeReply = z.infer<typeof personAskJudgeReplySchema>;

export const PERSON_ASK_MAX_ITEMS = 5;

// The `ask_person` tool's input.
export const personAskInputSchema = z.object({
  items: z.array(personAskItemSchema).min(1).max(PERSON_ASK_MAX_ITEMS),
  judgeReplies: z.array(personAskJudgeReplySchema).max(PERSON_ASK_MAX_ITEMS).optional(),
});
export type PersonAskInput = z.infer<typeof personAskInputSchema>;

// What the judge said of one item, as the person sees it:
//   ask          an honest question (or a task only the person can do)
//   overruled    handed back, and asked again with the run's reply beside the judge's reason
//   not_checked  no judge answered (none assigned, busy, failed): asked unchecked
export const personAskMarkSchema = z.enum(['ask', 'overruled', 'not_checked']);
export type PersonAskMark = z.infer<typeof personAskMarkSchema>;

// The judge's call on one item.
export const askJudgeVerdictSchema = z.enum(['ask', 'decide', 'unclear']);
export type AskJudgeVerdict = z.infer<typeof askJudgeVerdictSchema>;

// One item as the person sees it: the item, its mark, and — when overruled — the judge's reason
// and the run's reply.
export const personAskShownItemSchema = z.object({
  item: personAskItemSchema,
  mark: personAskMarkSchema,
  judgeReason: z.string().max(300).optional(),
  reply: z.string().max(500).optional(),
});
export type PersonAskShownItem = z.infer<typeof personAskShownItemSchema>;

// The judge's record on the ask: judged, or not checked and why.
export const personAskJudgeRecordSchema = z.object({
  status: z.enum(['judged', 'not_checked']),
  model: z.string().optional(),
  tries: z.number().int().nonnegative(),
  // Why it is not checked: `no_judge`, `unavailable`, `failed`.
  reason: z.string().max(300).optional(),
  verdicts: z.array(
    z.object({
      itemId: z.string(),
      verdict: askJudgeVerdictSchema,
      reason: z.string().max(300),
    }),
  ),
});
export type PersonAskJudgeRecord = z.infer<typeof personAskJudgeRecordSchema>;

// The person's answer to one item. A question: an option, their own words, or the recommendation
// as it stands (intake's). A task: done, with a note if they like; or not done, saying why.
export const personAskQuestionAnswerSchema = z.union([
  z.object({ optionId: z.string().min(1).max(40) }),
  z.object({ text: z.string().min(1).max(4000) }),
  z.object({ useRecommendation: z.literal(true) }),
]);
export const personAskTaskAnswerSchema = z.union([
  z.object({ done: z.literal(true), note: z.string().max(4000).optional() }),
  z.object({ done: z.literal(false), note: z.string().min(1).max(4000) }),
]);
export const personAskAnswerSchema = z.union([
  personAskQuestionAnswerSchema,
  personAskTaskAnswerSchema,
]);
export type PersonAskAnswer = z.infer<typeof personAskAnswerSchema>;

export const personAskAnswerItemSchema = z.object({
  itemId: z.string().min(1).max(40),
  answer: personAskAnswerSchema,
});
export type PersonAskAnswerItem = z.infer<typeof personAskAnswerItemSchema>;

// POST /api/change-requests/:id/asks/:askId/answers
export const personAskAnswersBodySchema = z.object({
  answers: z.array(personAskAnswerItemSchema).min(1).max(PERSON_ASK_MAX_ITEMS),
});
export type PersonAskAnswersBody = z.infer<typeof personAskAnswersBodySchema>;

export const personAskParamsSchema = z.object({
  id: z.uuid(),
  askId: z.uuid(),
});

// `drafted` (stored, no ticket yet), `asked` (on its ticket, or awaited in a hosted session),
// `withdrawn` (never shown: the run delivered, or the worker died before it was asked).
export const personAskStateSchema = z.enum(['drafted', 'asked', 'withdrawn']);
export type PersonAskState = z.infer<typeof personAskStateSchema>;

// Why "Talk about it" is not offered on an ask, when it is not.
export const personAskChatRefusalSchema = z.enum(['look_only', 'no_session', 'not_headless']);
export type PersonAskChatRefusal = z.infer<typeof personAskChatRefusalSchema>;

// GET /api/change-requests/:id/asks/:askId
export const personAskViewSchema = z.object({
  id: z.uuid(),
  changeRequestId: z.uuid(),
  activityType: z.string(),
  stepKey: z.string(),
  activityRecordId: z.uuid(),
  state: personAskStateSchema,
  ticketId: z.uuid().nullable(),
  // The ticket's own state: `pending` until the answer is accepted.
  ticketStatus: z.enum(['pending', 'resolved', 'cancelled']).nullable(),
  items: z.array(personAskShownItemSchema),
  judge: personAskJudgeRecordSchema,
  answers: z.array(personAskAnswerItemSchema).nullable(),
  answeredBy: z.string().nullable(),
  answeredAt: z.string().nullable(),
  createdAt: z.string(),
  // The step-in chat on the asking session: its conversation, when "Talk about it" is offered;
  // else why not.
  chat: z.union([
    z.object({ available: z.literal(true), conversationId: z.string() }),
    z.object({ available: z.literal(false), reason: personAskChatRefusalSchema }),
  ]),
});
export type PersonAskView = z.infer<typeof personAskViewSchema>;
