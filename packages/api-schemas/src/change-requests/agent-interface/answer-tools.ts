// The chats' read tools (model-step-tools 10.1, 10.2): the `answer_*` blocks the operator's editor
// prints, served to Ask, step-in and run copy from the same composer
// (`change-requests/core/agent-interface/answers/`), and `cr_checks` — a change request's recorded
// check results with the base's own. Inputs only: an answer is the block's text, and `cr_checks`
// answers the core owner's shape.

import { z } from 'zod';

const changeRequestId = z.uuid();
const customerId = z.uuid();

// One change request by its number (`CR 4` → 4), and its repository when the number names several.
export const crAnswerInputSchema = z.object({
  number: z.number().int().min(1).describe('The change request number (CR 4 → 4).'),
  repository: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe('The repository name or id, when the number names several.'),
});

export const envAnswerInputSchema = z.object({});

export const waitingAnswerInputSchema = z.object({
  customerId: customerId.optional().describe('One customer, when you may see several.'),
});

export const CR_ANSWER_TOOL_INPUTS = {
  answer_cr_now: crAnswerInputSchema,
  answer_cr_reviews: crAnswerInputSchema,
  answer_cr_timing: crAnswerInputSchema,
  answer_cr_changes: crAnswerInputSchema,
  answer_cr_errors: crAnswerInputSchema,
  answer_env: envAnswerInputSchema,
  answer_waiting: waitingAnswerInputSchema,
} as const;
export type CrAnswerToolName = keyof typeof CR_ANSWER_TOOL_INPUTS;
export type CrAnswerInput = z.infer<typeof crAnswerInputSchema>;

export const crChecksInputSchema = z.object({
  changeRequestId,
  // One phase's verification runs; omitted: every run.
  phaseId: z.string().trim().min(1).max(100).optional(),
});
export type CrChecksInput = z.infer<typeof crChecksInputSchema>;

export const CR_CHECKS_TOOL_INPUTS = { cr_checks: crChecksInputSchema } as const;
export type CrChecksToolName = keyof typeof CR_CHECKS_TOOL_INPUTS;
