// `gate.decided` — what the activity CLAIMED and what was CHECKED. Emitted by
// the structured-contract engine on every validation outcome: a schema
// reject, a gate reject, or an allow. On an allow the payload carries the
// accepted `documentConformance` rows, each stamped by the conformance rule
// with whether its citation was actually verified against the worktree —
// `not_checked` when there was no snapshot to check against, which is never
// a pass. `upstreamConformance` is the reviewer's attestation of the
// producer's rows (the fourth ledger column); `claimsNotDelivered` names the
// producer claims it owed nothing for, because it was never shown them. Since
// 0.14.0 the rows carry their per-obligation answers and attestations, and the
// payload the digests of the obligation lists answered and attested.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';

export const verifiedSchema = z.enum(['checked', 'not_checked']);
export type Verified = z.infer<typeof verifiedSchema>;

// One answer to one obligation of the document (0.14.0, design-review-convergence 7.4): its
// number on the document (`<documentId>#<n>`) and how the doer answered it. Absent on a line
// written before 0.14.0, and on a row that answered the document as a whole.
export const auditObligationAnswerSchema = z.object({
  n: z.number().int().min(1),
  status: z.enum(['holds', 'not_applicable', 'not_followed']),
  locator: z.string().optional(),
  reason: z.string().optional(),
  // What the gate checked of this answer (in-session-doer-validation 1.6): `checked` when its
  // cited path resolved or its cited content was read and matched; else `not_checked`. Absent on
  // a line written before it — read the row's `verified` then.
  verified: verifiedSchema.optional(),
});
export type AuditObligationAnswer = z.infer<typeof auditObligationAnswerSchema>;

export const auditDocumentConformanceSchema = z.object({
  documentId: z.string().min(1),
  status: z.enum(['holds', 'not_applicable', 'waived']),
  locator: z.string().optional(),
  reason: z.string().optional(),
  decisionId: z.string().optional(),
  verified: verifiedSchema,
  // 0.14.0 — the delivered document's force and evidence kind, and the per-obligation answers.
  // All absent on a line written before 0.14.0.
  severity: z.enum(['blocking', 'advisory', 'info']).optional(),
  evidence: z.string().optional(),
  items: z.array(auditObligationAnswerSchema).optional(),
});
export type AuditDocumentConformance = z.infer<typeof auditDocumentConformanceSchema>;

export const auditUpstreamConformanceSchema = z.object({
  documentId: z.string().min(1),
  // 0.14.0 — the obligation attested (`<documentId>#<n>`); absent on a per-document row and on a
  // line written before 0.14.0.
  obligationId: z.string().optional(),
  // The producer activity whose row is being attested.
  activityType: z.string().min(1),
  assessment: z.enum(['confirmed', 'disputed']),
  reason: z.string().optional(),
  // in-session-doer-validation 6.1 — where the reviewer looked, on a confirmed `holds`; and
  // whether the gate could check that locator. Absent on a line written before.
  locator: z.string().optional(),
  verified: verifiedSchema.optional(),
});
export type AuditUpstreamConformance = z.infer<typeof auditUpstreamConformanceSchema>;

// A producer's blocking claim on a document the reviewer was NOT given (it
// missed the per-activity cap). Nobody attests it — the reviewer never saw the
// document — and it is recorded here so it is never silently passed either.
export const auditClaimNotDeliveredSchema = z.object({
  documentId: z.string().min(1),
  // The producer activity that made the claim.
  activityType: z.string().min(1),
});
export type AuditClaimNotDelivered = z.infer<typeof auditClaimNotDeliveredSchema>;

export const gateDecidedPayloadSchema = z.object({
  contractId: z.string().min(1),
  decision: z.enum(['allow', 'deny']),
  denyKind: z.enum(['schema', 'gate']).optional(),
  // The corrective-deny text on a `gate` deny; the validation summary on a
  // `schema` deny. Absent on allow.
  reason: z.string().optional(),
  documentConformance: z.array(auditDocumentConformanceSchema).default([]),
  upstreamConformance: z.array(auditUpstreamConformanceSchema).default([]),
  // On an allow: the producer claims this reviewer owed no attestation for,
  // because their documents were not delivered to it (review-gate-robustness 4b).
  claimsNotDelivered: z.array(auditClaimNotDeliveredSchema).default([]),
  // 0.14.0 — the obligation ledger (design-review-convergence 7.2). On a doer's allow: the digest
  // of the list it answered. On a reviewer's allow: the digest of each producer's list it
  // attested, by producer activity type. Absent on a line written before 0.14.0, and when the
  // activity had no list.
  ledgerDigest: z.string().optional(),
  attestedLedgers: z.record(z.string(), z.string()).optional(),
});
export type GateDecidedPayload = z.infer<typeof gateDecidedPayloadSchema>;

export const gateDecidedSchema = auditEnvelopeSchema.extend({
  type: z.literal('gate.decided'),
  payload: gateDecidedPayloadSchema,
});
export type GateDecidedEvent = z.infer<typeof gateDecidedSchema>;
