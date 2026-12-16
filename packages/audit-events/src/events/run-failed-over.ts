// `run.failed_over` — a step's run left one subscription link for the next (§4, 1.5b): which
// link it left and why, what the abandoned attempt spent, and the links passed over before.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const skippedLinkSchema = z.object({
  harness: z.string().min(1),
  model: z.string().min(1),
  // `disabled`, `needs_login`, `cooldown`, `low_usage`, `same_family_as_producer`,
  // `not_read_only`, `unknown_profile`, `busy` — a string, so a new one never quarantines.
  reason: z.string().min(1),
});

export const runFailedOverPayloadSchema = z.object({
  fromLink: z.number().int().positive(),
  fromHarness: z.string().min(1),
  fromModel: z.string().min(1),
  errorClass: z.string().min(1),
  durationMs: z.number().int().nonnegative(),
  tokensInput: z.number().int().nonnegative().optional(),
  tokensCachedInput: z.number().int().nonnegative().optional(),
  tokensOutput: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().nullable().optional(),
  skipped: z.array(skippedLinkSchema).max(10),
});
export type RunFailedOverPayload = z.infer<typeof runFailedOverPayloadSchema>;

export const runFailedOverSchema = auditEnvelopeSchema.extend({
  type: z.literal('run.failed_over'),
  payload: runFailedOverPayloadSchema,
});
export type RunFailedOverEvent = z.infer<typeof runFailedOverSchema>;
