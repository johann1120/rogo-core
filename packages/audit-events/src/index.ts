// `@rogo/audit-events` — the audit event contract: the facts the pipeline
// emits as `kind: "audit"` log lines, read from Loki (`pnpm logs audit`). The
// fixtures under `test/fixtures/v<N>/` are the compatibility test: every line
// there keeps parsing, so every line already in the logs does.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { z } from 'zod';
import { SCHEMA_VERSION } from './envelope.js';
import {
  type accessRefusedPayloadSchema,
  accessRefusedSchema,
  type grantChangePayloadSchema,
  grantGivenSchema,
  grantRemovedSchema,
} from './events/access.js';
import {
  type activityFinishedPayloadSchema,
  activityFinishedSchema,
} from './events/activity-finished.js';
import {
  type activityStartedPayloadSchema,
  activityStartedSchema,
} from './events/activity-started.js';
import {
  type agentActionTakenPayloadSchema,
  agentActionTakenSchema,
} from './events/agent-action-taken.js';
import { type agentTracePayloadSchema, agentTraceSchema } from './events/agent-trace.js';
import { type askJudgedPayloadSchema, askJudgedSchema } from './events/ask-judged.js';
import {
  type crControlRequestedPayloadSchema,
  crControlRequestedSchema,
} from './events/cr-control-requested.js';
import {
  type crMergeResolvedPayloadSchema,
  crMergeResolvedSchema,
} from './events/cr-merge-resolved.js';
import {
  type crReconcileRequestedPayloadSchema,
  crReconcileRequestedSchema,
} from './events/cr-reconcile-requested.js';
import {
  type crRecoveryRequestedPayloadSchema,
  crRecoveryRequestedSchema,
} from './events/cr-recovery-requested.js';
import {
  type crRedoRequestedPayloadSchema,
  crRedoRequestedSchema,
} from './events/cr-redo-requested.js';
import {
  type crReleaseRequestedPayloadSchema,
  crReleaseRequestedSchema,
} from './events/cr-release-requested.js';
import {
  type crStatusChangedPayloadSchema,
  crStatusChangedSchema,
} from './events/cr-status-changed.js';
import { type crSteppedInPayloadSchema, crSteppedInSchema } from './events/cr-stepped-in.js';
import {
  type customerReleaseMarkedPayloadSchema,
  customerReleaseMarkedSchema,
} from './events/customer-release.js';
import {
  type documentsDeliveredPayloadSchema,
  documentsDeliveredSchema,
} from './events/documents-delivered.js';
import { type gateDecidedPayloadSchema, gateDecidedSchema } from './events/gate-decided.js';
import { type gitDeliveredPayloadSchema, gitDeliveredSchema } from './events/git-delivered.js';
import { type harnessErrorPayloadSchema, harnessErrorSchema } from './events/harness-error.js';
import {
  type nextActionActedPayloadSchema,
  nextActionActedSchema,
  type nextActionRefusedPayloadSchema,
  nextActionRefusedSchema,
} from './events/next-action.js';
import {
  type obligationJudgedPayloadSchema,
  obligationJudgedSchema,
} from './events/obligation-judged.js';
import {
  type phaseCommittedPayloadSchema,
  phaseCommittedSchema,
} from './events/phase-committed.js';
import { type planFiledPayloadSchema, planFiledSchema } from './events/plan-filed.js';
import {
  type readyCheckCompletedPayloadSchema,
  readyCheckCompletedSchema,
} from './events/ready-check-completed.js';
import { type reviewDecidedPayloadSchema, reviewDecidedSchema } from './events/review-decided.js';
import { type runFailedOverPayloadSchema, runFailedOverSchema } from './events/run-failed-over.js';
import {
  type sessionInterruptedPayloadSchema,
  sessionInterruptedSchema,
} from './events/session-interrupted.js';
import {
  type sessionResumedPayloadSchema,
  sessionResumedSchema,
} from './events/session-resumed.js';
import { siteAddedSchema, type siteChangePayloadSchema, siteRemovedSchema } from './events/site.js';
import {
  type stepAttemptStartedPayloadSchema,
  stepAttemptStartedSchema,
} from './events/step-attempt-started.js';
import {
  type submitRejectedPayloadSchema,
  submitRejectedSchema,
} from './events/submit-rejected.js';
import {
  type ticketCancelledPayloadSchema,
  ticketCancelledSchema,
} from './events/ticket-cancelled.js';
import { type ticketOpenedPayloadSchema, ticketOpenedSchema } from './events/ticket-opened.js';
import {
  type ticketResolvedPayloadSchema,
  ticketResolvedSchema,
} from './events/ticket-resolved.js';
import type { AuditSubject } from './subject.js';

export * from './agent-action.js';
export * from './envelope.js';
export * from './events/access.js';
export * from './events/activity-finished.js';
export * from './events/activity-started.js';
export * from './events/agent-action-taken.js';
export * from './events/agent-trace.js';
export * from './events/ask-judged.js';
export * from './events/cr-control-requested.js';
export * from './events/cr-merge-resolved.js';
export * from './events/cr-reconcile-requested.js';
export * from './events/cr-recovery-requested.js';
export * from './events/cr-redo-requested.js';
export * from './events/cr-release-requested.js';
export * from './events/cr-status-changed.js';
export * from './events/cr-stepped-in.js';
export * from './events/customer-release.js';
export * from './events/documents-delivered.js';
export * from './events/gate-decided.js';
export * from './events/git-delivered.js';
export * from './events/harness-error.js';
export * from './events/next-action.js';
export * from './events/obligation-judged.js';
export * from './events/phase-committed.js';
export * from './events/plan-filed.js';
export * from './events/ready-check-completed.js';
export * from './events/review-decided.js';
export * from './events/run-failed-over.js';
export * from './events/session-interrupted.js';
export * from './events/session-resumed.js';
export * from './events/site.js';
export * from './events/step-attempt-started.js';
export * from './events/submit-rejected.js';
export * from './events/ticket-cancelled.js';
export * from './events/ticket-opened.js';
export * from './events/ticket-resolved.js';
export * from './limits.js';
export * from './subject.js';
export * from './writers.js';

// The v1 union. A new event type is one more member here, one more file
// under `events/`, and one more fixture — nothing else in this package.
export const auditEventSchema = z.discriminatedUnion('type', [
  grantGivenSchema,
  grantRemovedSchema,
  accessRefusedSchema,
  siteAddedSchema,
  siteRemovedSchema,
  customerReleaseMarkedSchema,
  activityStartedSchema,
  activityFinishedSchema,
  ticketOpenedSchema,
  ticketResolvedSchema,
  documentsDeliveredSchema,
  gateDecidedSchema,
  submitRejectedSchema,
  // 0.5.0 — the CR retrospective's facts (rogo-mvp `_plans/cr-retro/detailed-design.md` §4).
  agentTraceSchema,
  crControlRequestedSchema,
  crRedoRequestedSchema,
  crStatusChangedSchema,
  gitDeliveredSchema,
  harnessErrorSchema,
  phaseCommittedSchema,
  reviewDecidedSchema,
  runFailedOverSchema,
  stepAttemptStartedSchema,
  ticketCancelledSchema,
  // 0.7.0 — the retrospective's own facts (0.6.0) are retired with rogo-admin
  // (rogo-mvp `_plans/cr-retro/run-audit-service.md`, 6.3).
  // 0.8.0 — a merge conflict with the target branch merged by a person
  // (rogo-mvp `_plans/merge-conflict-with-main.md`, 4.2).
  crMergeResolvedSchema,
  // 0.10.0 — an agent's act on the record: the optional `agent` context on
  // cr.control_requested and cr.redo_requested, and a reconcile someone asked for
  // (rogo-mvp `_plans/change-request-agent-interface.md`, 2.7).
  crReconcileRequestedSchema,
  // 0.11.0 — a workflow recovery someone asked for (rogo-mvp
  // `_plans/change-request-agent-interface.md`, 4.4).
  crRecoveryRequestedSchema,
  // 0.12.0 — an agent's act whose service writes no line of its own (rogo-mvp
  // `_plans/change-request-agent-interface.md`, 2.7).
  agentActionTakenSchema,
  // 0.15.0 — the doer's in-session checks on the record: the ready-for-review turn and each
  // round of the obligation judge, from the run's validation record (rogo-mvp
  // `_plans/in-session-doer-validation.md`, 10.1).
  readyCheckCompletedSchema,
  obligationJudgedSchema,
  // 0.16.0 — a session picked back up, and a drive of one interrupted (rogo-mvp
  // `_plans/mvp-rework/01-session-resume.md`, "Audit events").
  sessionResumedSchema,
  sessionInterruptedSchema,
  // 0.16.0 — a change request released from its stop point into implementation (rogo-mvp
  // `_plans/mvp-rework/10-cr-orchestration.md`).
  crReleaseRequestedSchema,
  // 0.16.0 — a person stepping into a running step, and a copy of one asked (rogo-mvp
  // `_plans/mvp-rework/04-join-any-session.md`, "Audit and run audit").
  crSteppedInSchema,
  // 0.16.0 — a run's ask of the person through its judge (rogo-mvp
  // `_plans/mvp-rework/05-asking-the-person.md`, "Audit").
  askJudgedSchema,
  // 0.17.0 — one act through the next-actions feature (rogo-mvp `_plans/next-actions.md`, 1.2).
  nextActionActedSchema,
  nextActionRefusedSchema,
  // 0.19.0 — a plan written in Rogo's work units filed as features and work items (rogo-mvp
  // `_plans/plans-in-rogo-work-units.md`, 5.4).
  planFiledSchema,
]);
export type AuditEvent = z.infer<typeof auditEventSchema>;
export type AuditEventType = AuditEvent['type'];

export const AUDIT_EVENT_TYPES: readonly AuditEventType[] = auditEventSchema.options.map(
  (option) => option.shape.type.value,
);

// What an emitter is handed: the fact (`type`, `subject`, `payload`) and,
// optionally, the correlation id when the caller knows it better than the
// ambient frame does. Everything else in the envelope is the emitter's to
// stamp. `payload` is the schema's INPUT shape, so defaulted fields may be
// omitted.
interface Input<TType extends AuditEventType, TPayload> {
  type: TType;
  subject: AuditSubject;
  payload: TPayload;
  correlationId?: string;
}
export type AuditEventInput =
  | Input<'grant.given', z.input<typeof grantChangePayloadSchema>>
  | Input<'grant.removed', z.input<typeof grantChangePayloadSchema>>
  | Input<'access.refused', z.input<typeof accessRefusedPayloadSchema>>
  | Input<'site.added', z.input<typeof siteChangePayloadSchema>>
  | Input<'site.removed', z.input<typeof siteChangePayloadSchema>>
  | Input<'customer_release.marked', z.input<typeof customerReleaseMarkedPayloadSchema>>
  | Input<'activity.started', z.input<typeof activityStartedPayloadSchema>>
  | Input<'activity.finished', z.input<typeof activityFinishedPayloadSchema>>
  | Input<'ticket.opened', z.input<typeof ticketOpenedPayloadSchema>>
  | Input<'ticket.resolved', z.input<typeof ticketResolvedPayloadSchema>>
  | Input<'documents.delivered', z.input<typeof documentsDeliveredPayloadSchema>>
  | Input<'gate.decided', z.input<typeof gateDecidedPayloadSchema>>
  | Input<'submit.rejected', z.input<typeof submitRejectedPayloadSchema>>
  | Input<'agent.trace', z.input<typeof agentTracePayloadSchema>>
  | Input<'agent.action_taken', z.input<typeof agentActionTakenPayloadSchema>>
  | Input<'ask.judged', z.input<typeof askJudgedPayloadSchema>>
  | Input<'cr.control_requested', z.input<typeof crControlRequestedPayloadSchema>>
  | Input<'cr.merge_resolved', z.input<typeof crMergeResolvedPayloadSchema>>
  | Input<'cr.reconcile_requested', z.input<typeof crReconcileRequestedPayloadSchema>>
  | Input<'cr.recovery_requested', z.input<typeof crRecoveryRequestedPayloadSchema>>
  | Input<'cr.redo_requested', z.input<typeof crRedoRequestedPayloadSchema>>
  | Input<'cr.release_requested', z.input<typeof crReleaseRequestedPayloadSchema>>
  | Input<'cr.status_changed', z.input<typeof crStatusChangedPayloadSchema>>
  | Input<'cr.stepped_in', z.input<typeof crSteppedInPayloadSchema>>
  | Input<'git.delivered', z.input<typeof gitDeliveredPayloadSchema>>
  | Input<'next_action.acted', z.input<typeof nextActionActedPayloadSchema>>
  | Input<'next_action.refused', z.input<typeof nextActionRefusedPayloadSchema>>
  | Input<'harness.error', z.input<typeof harnessErrorPayloadSchema>>
  | Input<'obligation.judged', z.input<typeof obligationJudgedPayloadSchema>>
  | Input<'phase.committed', z.input<typeof phaseCommittedPayloadSchema>>
  | Input<'plan.filed', z.input<typeof planFiledPayloadSchema>>
  | Input<'ready_check.completed', z.input<typeof readyCheckCompletedPayloadSchema>>
  | Input<'review.decided', z.input<typeof reviewDecidedPayloadSchema>>
  | Input<'run.failed_over', z.input<typeof runFailedOverPayloadSchema>>
  | Input<'session.interrupted', z.input<typeof sessionInterruptedPayloadSchema>>
  | Input<'session.resumed', z.input<typeof sessionResumedPayloadSchema>>
  | Input<'step.attempt_started', z.input<typeof stepAttemptStartedPayloadSchema>>
  | Input<'ticket.cancelled', z.input<typeof ticketCancelledPayloadSchema>>;

export type ParseAuditEventResult = { ok: true; event: AuditEvent } | { ok: false; error: string };

/**
 * Parse one log line into an audit event. Never throws: a line that is not
 * JSON, not an object, of an unknown schema version or failing its schema
 * comes back `ok: false` with a reason the admin can quarantine it under.
 * Dispatches on `schemaVersion`, so a v2 parser is added beside this one
 * while v1 lines keep parsing.
 */
export function parseAuditEvent(line: string): ParseAuditEventResult {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (error) {
    return { ok: false, error: `invalid_json: ${errorMessage(error)}` };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'not_an_object' };
  }
  const version = (raw as Record<string, unknown>)['schemaVersion'];
  if (version === SCHEMA_VERSION) {
    const parsed = auditEventSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, event: parsed.data }
      : { ok: false, error: `schema_v1: ${z.prettifyError(parsed.error)}` };
  }
  // A later version is added as another branch here, beside v1, never in
  // place of it.
  return { ok: false, error: `unsupported_schema_version: ${String(version)}` };
}
