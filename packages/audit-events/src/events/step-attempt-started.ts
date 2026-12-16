// `step.attempt_started` — one attempt of a pipeline step began, and why (§4, 1.3). Emitted
// by the executor once the step's context is gathered, so it knows the redo and the prior
// comments the attempt runs with.
//
// The trigger rule: the previous record of this step failed or was cancelled → `resume`; a
// redo applied after the previous record started → `redo`; cycle > 1 → `send_back`;
// otherwise `first`. Send-backs and redos are attempts, not retries; a retry is `resume` or
// `temporalAttempt > 1`. `carry_on`: the attempt carries on a session a person stepped into
// (_plans/mvp-rework/04-join-any-session.md) — it wins over every other rule. `answer`: the
// attempt carries the person's answers to the run's ask (_plans/mvp-rework/05-asking-the-person.md).

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { MODEL_TEXT_MAX } from '../limits.js';

export const stepTriggerSchema = z.enum([
  'first',
  'send_back',
  'resume',
  'redo',
  'carry_on',
  'answer',
]);
export type StepTrigger = z.infer<typeof stepTriggerSchema>;

export const stepAttemptStartedPayloadSchema = z.object({
  // The step's id without its cycle (`<stepId>--<activityType>`), and the full key.
  stepId: z.string().min(1),
  stepKey: z.string().min(1),
  cycle: z.number().int().positive(),
  // Records of this step id, whatever the cycle, this one included.
  attemptOfStep: z.number().int().positive(),
  trigger: stepTriggerSchema,
  temporalAttempt: z.number().int().positive(),
  previousRecordId: z.string().min(1).optional(),
  previousError: z.string().max(MODEL_TEXT_MAX).optional(),
  redoNumber: z.number().int().positive().optional(),
  priorCommentCount: z.number().int().nonnegative(),
});
export type StepAttemptStartedPayload = z.infer<typeof stepAttemptStartedPayloadSchema>;

export const stepAttemptStartedSchema = auditEnvelopeSchema.extend({
  type: z.literal('step.attempt_started'),
  payload: stepAttemptStartedPayloadSchema,
});
export type StepAttemptStartedEvent = z.infer<typeof stepAttemptStartedSchema>;
