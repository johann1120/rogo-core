// A done CR's plan, with what its developers reported (failures-always-visible
// 2.7). Once the worktree is gone the plan is read back from the release
// planner's own submission — every step `pending` — so a step a developer
// reported `blocked`, with its note, would read as untouched. The CR's
// `cr.step.reported` events are the record of each report; folded over the
// submission in order, the latest report of each step wins.
//
// Pure: callers hand in the events.

import type { PlanFile } from '@rogo/api-schemas';

import type { EventLogRow } from '../../../shared/core/domain/event-log.js';

export function overlayStepReports(plan: PlanFile, rows: readonly EventLogRow[]): PlanFile {
  const reports = rows
    .filter((row) => row.eventType === 'cr.step.reported')
    .toSorted((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  if (reports.length === 0) return plan;
  const latest = new Map<string, { status: 'in_progress' | 'done' | 'blocked'; note?: string }>();
  for (const { eventData: d } of reports) {
    const status = d['status'];
    if (typeof d['planPhaseId'] !== 'string' || typeof d['stepId'] !== 'string') continue;
    if (status !== 'in_progress' && status !== 'done' && status !== 'blocked') continue;
    latest.set(`${d['planPhaseId']}/${d['stepId']}`, {
      status,
      ...(typeof d['note'] === 'string' && { note: d['note'] }),
    });
  }
  return {
    ...plan,
    phases: plan.phases.map((phase) => ({
      ...phase,
      steps: phase.steps.map((step) => {
        const report = latest.get(`${phase.id}/${step.id}`);
        return report === undefined ? step : { ...step, ...report };
      }),
    })),
  };
}
