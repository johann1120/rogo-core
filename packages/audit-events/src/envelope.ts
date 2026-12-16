// The envelope every audit fact is wrapped in — Layer 1's emission contract.
// An emitter stamps everything here; an event type contributes only its
// `type` literal and its `payload` shape (see `events/`).
//
// The line on the wire is a pino log line: the envelope fields sit at the top
// level beside pino's own (`level`, `time`, `service`, `kind: "audit"`, `msg`).
// The schemas are therefore plain (stripping) objects, never strict — pino's
// keys are noise to the parser, not a reason to quarantine.

import { z } from 'zod';

import { auditSubjectSchema } from './subject.js';

// Bumped only for a change the v1 parser would reject. A v2 is added BESIDE
// v1 (`parseAuditEvent` dispatches on it); v1 fixtures keep parsing forever.
export const SCHEMA_VERSION = 1 as const;

// Which process wrote the line. Both pipeline processes log `service: "rogo-api"`,
// so this cannot be inferred from the pino base fields — the emitter is
// constructed with it.
export const auditProcessSchema = z.enum(['api', 'worker']);
export type AuditProcess = z.infer<typeof auditProcessSchema>;

export const auditSourceSchema = z.object({
  service: z.string().min(1),
  process: auditProcessSchema,
  // The deploy/commit SHA (`DEPLOY_SHA`), when the process knows it.
  deploySha: z.string().min(1).optional(),
  // The compose project that wrote the line (`ROGO_STACK`): `rogo`, `rogo-local`,
  // `rogo-develop`, `rogo-e2e-<n>` (one per e2e shard; `rogo-e2e` before the shards). Absent
  // on lines written before 0.4.0, and from a process that was not told.
  stack: z
    .string()
    .regex(/^[a-z0-9-]{1,40}$/)
    .optional(),
});
export type AuditSource = z.infer<typeof auditSourceSchema>;

// W3C trace context, as OpenTelemetry renders it: 32 and 16 lowercase hex.
// Absent when no span is active (OTel off, or an emitter outside one).
const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;

export const auditEnvelopeSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  // Minted per emission — the admin's global dedup key.
  eventId: z.uuid(),
  type: z.string().min(1),
  occurredAt: z.iso.datetime(),
  subject: auditSubjectSchema,
  traceId: z.string().regex(TRACE_ID).optional(),
  spanId: z.string().regex(SPAN_ID).optional(),
  // The pipeline's own request/step correlation id. Optional: an emitter can
  // run outside a correlation frame, and an absent id is more honest than a
  // made-up one.
  correlationId: z.string().min(1).optional(),
  source: auditSourceSchema,
  payload: z.unknown(),
});
export type AuditEnvelope = z.infer<typeof auditEnvelopeSchema>;
