// The cross-cutting identity every audit fact carries — the "Cross-cutting"
// row of the MVP composition: change request, activity record, document id,
// document digest — plus the ticket id and the Temporal identity the
// activity events need. It is what the admin's projections join on, so it is
// part of the frozen contract: a field may be added, never renamed.
//
// Every field is optional on purpose. An activity that runs outside a change
// request still starts and finishes, and a fact that HAS a subject field must
// carry it — an emitter that knows the record id and omits it breaks the
// ledger's join, which is the one thing a reconciliation cannot recover.

import { z } from 'zod';

// A run's place on a review panel (_plans/review-panels.md 5.3, 0.9.0): a
// member's run carries its key (`m1`, `m2`, …), the consolidator's carries
// none. Every fact a panel run emits names it, so a member's verdict is never
// read as the gate's and nothing a member did is left out of the record.
export const auditPanelSchema = z.object({
  role: z.enum(['member', 'consolidator']),
  key: z.string().min(1).optional(),
});
export type AuditPanel = z.infer<typeof auditPanelSchema>;

export const auditSubjectSchema = z.object({
  changeRequestId: z.string().min(1).optional(),
  // The ActivityRecord id — derived from Temporal identity by the worker
  // (`activityRecordIdFor`), so it is the same across retries and the same
  // in the interceptor and in the executor.
  activityRecordId: z.string().min(1).optional(),
  activityType: z.string().min(1).optional(),
  phaseId: z.string().min(1).optional(),
  ticketId: z.string().min(1).optional(),
  documentId: z.string().min(1).optional(),
  documentDigest: z.string().min(1).optional(),
  // The run's owner when it is not a change request's activity
  // (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b): the
  // label the owning feature writes (`'cr-intake'`) and its record's id. A
  // feature's run carries these in place of the change request and record
  // ids, so the record reads by owner as well as by change request.
  ownerFeature: z.string().min(1).optional(),
  ownerId: z.string().min(1).optional(),
  // Absent on a single agent's run, and on every line written before panels.
  panel: auditPanelSchema.optional(),
});
export type AuditSubject = z.infer<typeof auditSubjectSchema>;

// Temporal's own identity of one activity attempt. `activityId` is stable
// across retries of the same scheduled activity; `attempt` is 1-based.
export const temporalIdentitySchema = z.object({
  workflowId: z.string().min(1),
  runId: z.string().min(1),
  activityId: z.string().min(1),
  attempt: z.number().int().positive(),
});
export type TemporalIdentity = z.infer<typeof temporalIdentitySchema>;
