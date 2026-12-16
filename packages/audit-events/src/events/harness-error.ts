// `harness.error` — an agent run on a change request's step ended in an error (§4, 1.5):
// the run that failed the step, or a subscription link that failed over to the next. Emitted
// where the CR context and the error's class meet (`BaseAgent`), never from a runner, which
// knows no CR.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { MODEL_TEXT_MAX } from '../limits.js';

export const harnessErrorPayloadSchema = z.object({
  harness: z.string().min(1),
  provider: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  // The provider error vocabulary (`exhausted`, `rate_limited`, `unreachable`,
  // `server_error`, `timeout`, `bad_request`, `auth`, `unknown`) as a string, so a new
  // class never quarantines a line.
  errorClass: z.string().min(1),
  // A ceiling the run hit before it submitted: `max_turns`, `budget`, `rejected_submits`; or
  // `no_progress`, the host's stop on an accepted payload that kept drawing the same finding.
  stopReason: z.string().min(1).optional(),
  // The subscription link (1-based) the run was on, when it ran on a chain.
  link: z.number().int().positive().optional(),
  // Whether the run moved on to another link because of it.
  failedOver: z.boolean(),
  message: z.string().max(MODEL_TEXT_MAX),
  tokensInput: z.number().int().nonnegative().optional(),
  tokensOutput: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().nullable().optional(),
});
export type HarnessErrorPayload = z.infer<typeof harnessErrorPayloadSchema>;

export const harnessErrorSchema = auditEnvelopeSchema.extend({
  type: z.literal('harness.error'),
  payload: harnessErrorPayloadSchema,
});
export type HarnessErrorEvent = z.infer<typeof harnessErrorSchema>;
