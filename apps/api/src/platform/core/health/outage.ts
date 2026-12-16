// Trouble that hits everything, said once (_plans/initiatives-and-epics/detailed-design-stage3.md,
// decision 7). Moved here from `core/in-flight/view.ts` (stage 4, 7c) so the Dashboard and the
// Dispatcher read one definition of what holds running work: the Dispatcher starts nothing while
// a holding check fails.

import type { InFlightOutage, ReadinessCheckResult, SystemStatusReport } from '@rogo/api-schemas';

import { refusesNewWork } from '../domain/system-status.js';

// The checks whose failure holds running work: no worker polls the queue, or Temporal cannot be
// reached. Rule 1 of PipelineView holds the same.
export const HOLDING_CHECKS: ReadonlySet<string> = new Set([
  'temporal.worker_queue',
  'probe.temporal',
]);

// A few words for the rows an outage holds, and for the line.
const OUTAGE_LABELS: ReadonlyMap<string, string> = new Map([
  ['temporal.worker_queue', 'no worker'],
  ['probe.temporal', 'Temporal unreachable'],
]);

// A check that holds running work first; otherwise a blocking check, which only means nothing
// new can start.
export function outageOf(
  status: SystemStatusReport,
  failingSince: ReadonlyMap<string, Date>,
  now: Date,
): InFlightOutage | null {
  const failing = status.checks.filter((check) => !check.passed);
  const pick: ReadinessCheckResult | undefined =
    failing.find((check) => HOLDING_CHECKS.has(check.id)) ??
    failing.find((check) => check.blocking);
  if (pick === undefined) return null;
  return {
    checkId: pick.id,
    title: pick.title,
    detail: pick.detail ?? null,
    fix: pick.fix ?? null,
    since: (failingSince.get(pick.id) ?? now).toISOString(),
    holding: HOLDING_CHECKS.has(pick.id),
    label: OUTAGE_LABELS.get(pick.id) ?? pick.title,
  };
}

// Whether new work may start now (stage 4, 8): nothing refuses new work, and no check that holds
// running work fails. `assignments.global` alone is not enough: a dead worker or an unreachable
// Temporal is only "degraded".
export function newWorkMayStart(status: SystemStatusReport): boolean {
  return (
    !refusesNewWork(status.status) &&
    !status.checks.some((check) => !check.passed && HOLDING_CHECKS.has(check.id))
  );
}
