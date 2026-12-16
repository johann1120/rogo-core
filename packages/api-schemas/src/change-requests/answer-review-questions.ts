// `submit_answers` — the doer's answers to a reviewer's questions, asked before its verdict
// (design-review-convergence 8.4).
//
// A reviewer at a gate that cycles may ask up to three questions on its submission. The gate then
// runs ONE short doer run per cycle (`answer_review_questions`) that answers every question the
// round asked — read-only, no edits, no other deliverable — and runs only the asking reviewers again
// with the answers. A question therefore costs one short run, not a cycle.
//
// The questions are TOLD, never gathered: the gate states them on the run's parameters, renumbered
// `Q1`…`Qn` across the round so two reviewers' `q1` never collide. The answer names that id.

import { z } from 'zod';

// The ids the gate gives a round's questions: `Q1`, `Q2`, … (at most three per asking reviewer).
export const ROUND_QUESTION_ID_PATTERN = /^Q\d{1,3}$/;

export const roundQuestionIdSchema = z
  .string()
  .regex(ROUND_QUESTION_ID_PATTERN)
  .describe('The question id from "Questions to answer" (`Q1`, `Q2`, …), exactly as listed.');

// One question as the gate states it on the answer run's parameters.
export const roundQuestionSchema = z.object({
  id: roundQuestionIdSchema,
  // The reviewer activity type that asked it.
  reviewer: z.string().min(1).max(100),
  // The id the reviewer gave it in its own payload (`q1`).
  reviewerQuestionId: z.string().min(1).max(40),
  // The asking reviewer's record.
  recordId: z.string().min(1).max(100).nullable(),
  text: z.string().min(1).max(600),
  obligationIds: z.array(z.string().min(3).max(90)).max(10).optional(),
});
export type RoundQuestion = z.infer<typeof roundQuestionSchema>;

export const roundAnswerSchema = z.object({
  questionId: roundQuestionIdSchema,
  text: z
    .string()
    .min(1)
    .max(1000)
    .describe(
      'The answer, from the work as it stands — cite where (a section, phase or step id, a ' +
        '`path:line`, a test name). If the work does not settle it, say so plainly: that is an ' +
        'answer too.',
    ),
});
export type RoundAnswer = z.infer<typeof roundAnswerSchema>;

export const submitReviewAnswersSchema = z.object({
  answers: z
    .array(roundAnswerSchema)
    .max(30)
    .describe('One answer per question under "Questions to answer", by its id — every one.'),
});
export type SubmitReviewAnswersInput = z.infer<typeof submitReviewAnswersSchema>;

// One answer as the gate hands it to the reviewer that asked, keyed by the reviewer's own id.
export const reviewerAnswerSchema = z.object({
  questionId: z.string().min(1).max(40),
  question: z.string().min(1).max(600),
  text: z.string().min(1).max(1000),
});
export type ReviewerAnswer = z.infer<typeof reviewerAnswerSchema>;

// The step parameter keys the gate states (`shared-steps.ts`).
export const REVIEW_QUESTIONS_PARAMETER = 'reviewQuestions';
export const REVIEW_ANSWERS_PARAMETER = 'reviewAnswers';
export const DOER_ACTIVITY_TYPE_PARAMETER = 'doerActivityType';
export const SUPERSEDES_RECORD_PARAMETER = 'supersedesRecordId';
