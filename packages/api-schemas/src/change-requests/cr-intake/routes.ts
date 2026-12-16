// What `/api/cr-intake` takes (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e, "API"). Every route carries `customerId`; as in stage 1 it is a
// filter, not access control.

import { z } from 'zod';

import { intakeAnswerSchema, questionLevelSchema } from './proposal.js';

const uuid = z.uuid();

export const intakeCustomerQuerySchema = z.object({ customerId: uuid });
export type IntakeCustomerQuery = z.infer<typeof intakeCustomerQuerySchema>;

export const intakeListQuerySchema = z.object({ customerId: uuid, workItemId: uuid });
export type IntakeListQuery = z.infer<typeof intakeListQuerySchema>;

export const intakeParamsSchema = z.object({ id: uuid });

export const intakeVersionParamsSchema = z.object({
  id: uuid,
  version: z.coerce.number().int().positive(),
});

export const intakeAnswerParamsSchema = z.object({
  id: uuid,
  questionId: z.string().regex(/^Q\d+$/),
});

// `purpose: 'rework'` on an Epic with a plan reworks it (stage 4, 9b); its `reason` is required.
const startIntakeFields = z.object({
  customerId: uuid,
  workItemId: uuid,
  purpose: z.enum(['shape', 'rework']).default('shape'),
  reason: z.string().trim().min(1).max(4000).optional(),
});

function reworkHasReason(body: {
  purpose: 'shape' | 'rework';
  reason?: string | undefined;
}): boolean {
  return body.purpose !== 'rework' || body.reason !== undefined;
}

const REWORK_REASON = { message: 'A rework says why: give its reason.', path: ['reason'] };

export const startIntakeBodySchema = startIntakeFields.refine(reworkHasReason, REWORK_REASON);
export type StartIntakeBody = z.infer<typeof startIntakeBodySchema>;

// Outside production only: the agents the harness names — `cr_intake` runs on
// its own, and every change request approve creates is pinned to the others
// at its own scope. `stepParameters.nullScenario` picks the Null agent's
// proposal ('one_cr', 'epic_two_crs', 'needs_epic').
export const devStartIntakeBodySchema = startIntakeFields
  .extend({
    assignments: z
      .array(z.object({ activityType: z.string().min(1).max(60), agentId: uuid }))
      .max(60)
      .optional(),
    stepParameters: z.record(z.string(), z.unknown()).optional(),
  })
  .refine(reworkHasReason, REWORK_REASON);
export type DevStartIntakeBody = z.infer<typeof devStartIntakeBodySchema>;

const questionIdSchema = z.string().regex(/^Q\d+$/);

// One answer as the screen sends it: an option, the person's words, or the
// recommendation.
export const intakeAnswerItemSchema = z
  .object({
    questionId: questionIdSchema,
    optionId: z.string().min(1).max(40).optional(),
    text: z.string().min(1).max(4000).optional(),
    useRecommendation: z.literal(true).optional(),
  })
  .refine(
    (a) =>
      [a.optionId !== undefined, a.text !== undefined, a.useRecommendation === true].filter(Boolean)
        .length === 1,
    { message: 'an answer is exactly one of optionId, text or useRecommendation' },
  );
export type IntakeAnswerItem = z.infer<typeof intakeAnswerItemSchema>;

export const intakeAnswersBodySchema = z.object({
  customerId: uuid,
  answers: z.array(intakeAnswerItemSchema).min(1).max(5),
});
export type IntakeAnswersBody = z.infer<typeof intakeAnswersBodySchema>;

export const intakeQuestionLevelBodySchema = z.object({
  customerId: uuid,
  level: questionLevelSchema,
});
export type IntakeQuestionLevelBody = z.infer<typeof intakeQuestionLevelBodySchema>;

export const intakeChangeAnswerBodySchema = z.object({
  customerId: uuid,
  answer: intakeAnswerSchema,
});
export type IntakeChangeAnswerBody = z.infer<typeof intakeChangeAnswerBodySchema>;

export const intakeCommentBodySchema = z.object({
  customerId: uuid,
  // 'C1.scope', 'decisions.D5', 'understood'.
  anchor: z.string().min(1).max(80),
  text: z.string().min(1).max(4000),
});
export type IntakeCommentBody = z.infer<typeof intakeCommentBodySchema>;

export const intakeMessageBodySchema = z.object({
  customerId: uuid,
  text: z.string().min(1).max(4000),
});
export type IntakeMessageBody = z.infer<typeof intakeMessageBodySchema>;

export const intakeApproveBodySchema = z.object({
  customerId: uuid,
  // The version the person read: approve refuses any other.
  version: z.number().int().positive(),
  // A title the person edited, by the CR's key.
  titles: z.record(z.string().regex(/^C\d+$/), z.string().min(1).max(200)).optional(),
});
export type IntakeApproveBody = z.infer<typeof intakeApproveBodySchema>;

export const intakeCustomerBodySchema = z.object({ customerId: uuid });
export type IntakeCustomerBody = z.infer<typeof intakeCustomerBodySchema>;

// The person decides the shape (_plans/intake-reruns-and-ask-about-intake.md, 3.4): one change
// request, or an Epic. The analyst's verdict only suggests it.
export const intakeShapeSchema = z.enum(['one', 'epic']);
export type IntakeShape = z.infer<typeof intakeShapeSchema>;
export const intakeShapeBodySchema = z.object({ customerId: uuid, shape: intakeShapeSchema });
export type IntakeShapeBody = z.infer<typeof intakeShapeBodySchema>;

// Outside production only: approve with what the harness creates each change
// request with, and whether approve starts a single change request (`start:
// false` leaves the start to the harness, after its own pins). An Epic's plan
// starts nothing either way (plan step 1.8).
export const devIntakeApproveBodySchema = intakeApproveBodySchema.extend({
  autoMerge: z.boolean().optional(),
  targetBranch: z.string().min(1).max(200).optional(),
  start: z.boolean().optional(),
});
export type DevIntakeApproveBody = z.infer<typeof devIntakeApproveBodySchema>;
