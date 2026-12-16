// Which process may write which fact type — the table the admin's doors read
// (rogo-mvp `_plans/cr-retro/detailed-design.md` §3, §6.1). `/v1/logs` lands a
// line only when its `source.process` is a pipeline process AND that process
// may write the line's type; the admin's own facts and the analyst's are landed
// by the admin itself, through its in-process and analyst doors.
//
// Every event type has an entry: `writers.spec.ts` fails on a type that is
// missing, so a new type cannot reach the admin without saying who writes it.

import type { AuditProcess } from './envelope.js';
import type { AuditEventType } from './index.js';

export const PIPELINE_PROCESSES = ['api', 'worker'] as const satisfies readonly AuditProcess[];
export type PipelineProcess = (typeof PIPELINE_PROCESSES)[number];

export const FACT_WRITERS: Readonly<Record<AuditEventType, readonly AuditProcess[]>> = {
  'activity.started': ['worker'],
  'activity.finished': ['worker'],
  'ticket.opened': ['api', 'worker'],
  'ticket.resolved': ['api', 'worker'],
  'documents.delivered': ['api', 'worker'],
  'gate.decided': ['api', 'worker'],
  'submit.rejected': ['api', 'worker'],
  // 0.5.0 — the retrospective's capture facts. Both processes where the seam runs in both.
  'cr.status_changed': ['api', 'worker'],
  'cr.control_requested': ['api', 'worker'],
  'cr.redo_requested': ['api'],
  'step.attempt_started': ['worker'],
  'review.decided': ['api', 'worker'],
  'harness.error': ['api', 'worker'],
  'run.failed_over': ['api', 'worker'],
  'agent.trace': ['api', 'worker'],
  'git.delivered': ['worker'],
  'phase.committed': ['worker'],
  'ticket.cancelled': ['api', 'worker'],
  // 0.8.0 — the merge route runs in the api alone.
  'cr.merge_resolved': ['api'],
  // 0.10.0 — an agent's act runs in the api alone.
  'cr.reconcile_requested': ['api'],
  'grant.given': ['api'],
  'grant.removed': ['api'],
  'access.refused': ['api', 'worker'],
  'site.added': ['api'],
  'site.removed': ['api'],
  'customer_release.marked': ['api'],
  // 0.11.0 — a workflow recovery runs in the api alone.
  'cr.recovery_requested': ['api'],
  // 0.12.0 — an agent's act runs in the api alone.
  'agent.action_taken': ['api'],
  // 0.15.0 — the engine delivers in both processes: a headless run in the worker, a hosted
  // session's or a committed verdict's in the api.
  'ready_check.completed': ['api', 'worker'],
  'obligation.judged': ['api', 'worker'],
  // 0.16.0 — a session is driven by either process: a headless step's in the worker, a hosted
  // session's in the api.
  'session.resumed': ['api', 'worker'],
  'session.interrupted': ['api', 'worker'],
  // 0.16.0 — a release runs in the api alone (the route, the Dispatcher's pass).
  'cr.release_requested': ['api'],
  // 0.16.0 — a step-in: the api writes its request, carry-on, copy and notes; the worker its stop
  // and its too-late end (rogo-mvp `_plans/mvp-rework/04-join-any-session.md`).
  'cr.stepped_in': ['api', 'worker'],
  // 0.16.0 — the ask's judge runs in the asking run: a headless step's in the worker, a hosted
  // session's in the api.
  'ask.judged': ['api', 'worker'],
  // 0.17.0 — an act through the next-actions feature runs in the api alone.
  'next_action.acted': ['api'],
  'next_action.refused': ['api'],
  // 0.19.0 — a plan filed through `plan_file` runs in the api alone.
  'plan.filed': ['api'],
};

/** May `process` write a fact of `type`? An unknown type is never writable. */
export function mayWrite(type: string, process: AuditProcess): boolean {
  const writers = new Map<string, readonly AuditProcess[]>(Object.entries(FACT_WRITERS)).get(type);
  return writers?.includes(process) ?? false;
}

/** May this line come through `/v1/logs` — a pipeline process writing a type it may write? */
export function mayWriteThroughPipeline(type: string, process: AuditProcess): boolean {
  return (
    (PIPELINE_PROCESSES as readonly AuditProcess[]).includes(process) && mayWrite(type, process)
  );
}
