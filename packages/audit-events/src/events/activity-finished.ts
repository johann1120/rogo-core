// `activity.finished` — the attempt that `activity.started` announced ended,
// one way or the other. Emitted in the interceptor's `finally`, so a throw is
// a `failed` row rather than a missing one. A later persistence failure in
// the engine shows up here as `failed` and nowhere else — by design: the gate
// decision that preceded it is its own fact.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

// The cap on `failureMessage`: enough to name the reason, too short to carry a payload.
export const FAILURE_MESSAGE_MAX_CHARS = 200;

export const activityFinishedPayloadSchema = z.object({
  status: z.enum(['ok', 'failed']),
  // The error's constructor name (`ActivityCancelledError`, `ZodError`, …);
  // absent on `ok`.
  errorType: z.string().min(1).optional(),

  // ── What failed (failure-logging-and-diagnosis 2.4) ─────────────────────
  //
  // All optional and absent on `ok`, so a line written before them still
  // parses. The rule: the audit row carries a SHORT message, capped at
  // FAILURE_MESSAGE_MAX_CHARS, because a message may carry data; the full
  // message, its cause chain and the stack are in the logs only
  // (`activity.attempt.failed`).
  //
  // The ApplicationFailure's type — the thrown error's name when Temporal
  // converted it (`DomainError` subclasses, `RecordedActivityFailure`, …).
  failureType: z.string().min(1).optional(),
  // Whether Temporal was told never to retry it. Absent when the failure
  // carries no such flag.
  nonRetryable: z.boolean().optional(),
  // The innermost non-empty message on the cause chain, capped.
  failureMessage: z.string().min(1).max(FAILURE_MESSAGE_MAX_CHARS).optional(),
  durationMs: z.number().int().nonnegative(),
  // Repeated from the started row so the pair joins without the temporal
  // block: a `failed` attempt 1 and an `ok` attempt 2 share a record id.
  attempt: z.number().int().positive(),

  // ── What the attempt consumed ──────────────────────────────────────────
  //
  // EVERY field here is optional, so a v1 line written before this change
  // still parses and an activity with no model behind it (setCrStatusFn,
  // publish-event) simply omits them. They are filled by the executor, which
  // is the only thing that sees a run result — the interceptor picks them up
  // from the slate it left (`core/ports/ActivityCostSlate.port.ts`) rather
  // than reaching into an agent-shaped `unknown`.
  tokensInput: z.number().int().nonnegative().optional(),
  // The share of `tokensInput` served from a prompt cache. Inside it, never
  // added on top.
  tokensCachedInput: z.number().int().nonnegative().optional(),
  tokensOutput: z.number().int().nonnegative().optional(),
  // What the provider billed, in USD. THREE states, and a reader must keep
  // them apart: a number is the reported charge, `0` is genuinely free (a
  // local unauthenticated endpoint, or no model at all), and `null` is NOT
  // PRICED — it was billed and the provider never said how much. Absent
  // means the line predates this field.
  costUsd: z.number().nonnegative().nullable().optional(),
  // The model the step ASKED for.
  model: z.string().min(1).optional(),
  // The model that ANSWERED, when a gateway preset's fallback chain picked a
  // different one. Absent when it answered as asked.
  answeredModel: z.string().min(1).optional(),
  provider: z.string().min(1).optional(),

  // ── Where the time went (0.5.0) ────────────────────────────────────────
  //
  // Set by the executor on the same slate as the cost: gathering the context,
  // the agent's own loop, and delivering what it made. Time outside the loop is
  // `durationMs − agentLoopMs`. Absent on an activity with no agent.
  timing: z
    .object({
      contextMs: z.number().int().nonnegative(),
      agentLoopMs: z.number().int().nonnegative(),
      deliverMs: z.number().int().nonnegative(),
    })
    .optional(),
});
export type ActivityFinishedPayload = z.infer<typeof activityFinishedPayloadSchema>;

export const activityFinishedSchema = auditEnvelopeSchema.extend({
  type: z.literal('activity.finished'),
  payload: activityFinishedPayloadSchema,
});
export type ActivityFinishedEvent = z.infer<typeof activityFinishedSchema>;
