// `cr.status_changed` — a change request's status moved (rogo-mvp
// `_plans/cr-retro/detailed-design.md` §4, 1.1). Emitted by the one status writer, after its
// transaction commits and only when the write changed something, so a rolled-back write is
// never a fact. Started is `draft → requirements`; paused, resumed, blocked and finished are
// `toStatus` values.

import { z } from 'zod';

import { auditEnvelopeSchema } from '../envelope.js';
import { MODEL_TEXT_MAX } from '../limits.js';

// The org chain the CR hangs off, as ids — what the admin's `cr_progress` and the problem
// scope key on. Absent when the lookup failed: the fact goes out without it.
export const auditOrgSchema = z.object({
  clientId: z.string().min(1).optional(),
  customerId: z.string().min(1),
  customerName: z.string().min(1).optional(),
  productId: z.string().min(1),
  projectId: z.string().min(1),
  repositoryId: z.string().min(1),
});
export type AuditOrg = z.infer<typeof auditOrgSchema>;

export const crStatusChangedPayloadSchema = z.object({
  // The pipeline's status vocabulary as strings: a new status never quarantines a line.
  fromStatus: z.string().min(1),
  toStatus: z.string().min(1),
  reason: z.string().max(MODEL_TEXT_MAX).optional(),
  // Exact committed checkpoint whose status transition this fact witnesses.
  projectionEventId: z.string().min(1).optional(),
  org: auditOrgSchema.optional(),
  // The first 16 hex of sha256(title): two CRs with one title are one origin (three runs of
  // one `cr:test` scenario), without the title leaving the box.
  titleDigest: z
    .string()
    .regex(/^[0-9a-f]{16}$/)
    .optional(),
});
export type CrStatusChangedPayload = z.infer<typeof crStatusChangedPayloadSchema>;

export const crStatusChangedSchema = auditEnvelopeSchema.extend({
  type: z.literal('cr.status_changed'),
  payload: crStatusChangedPayloadSchema,
});
export type CrStatusChangedEvent = z.infer<typeof crStatusChangedSchema>;
