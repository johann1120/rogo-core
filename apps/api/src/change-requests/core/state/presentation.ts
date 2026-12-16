import type { CrProgressState } from '@rogo/api-schemas';
import { stopOf } from '../domain/stop-point.js';
import type { CrStateView } from './view.js';

export function projectedPlan(
  plan: import('@rogo/api-schemas').PlanFile | null,
  state: CrProgressState,
): import('@rogo/api-schemas').PlanFile | null {
  if (plan === null) return null;
  return {
    ...plan,
    phases: plan.phases.map((phase, index) => {
      const projected = state.phases.find((candidate) => candidate.number === index + 1);
      const status = projected?.status ?? 'pending';
      return { ...phase, status: status === 'blocked' ? 'failed' : status };
    }),
  };
}
export function projectedStop(
  view: CrStateView,
  after?: string | null,
): import('../domain/snapshot.js').CrStop | null {
  if (view.state.control.stop.at === null) return null;
  // The stop names the entry it blocks, after the detailed design's final review.
  // Its boundary may therefore be the planner or a later authorized redo target. Where the
  // triage's depth skipped the detailed design (a `minimal` triage, design-levels-adoption 9.4)
  // that is after the high-level design's review: the setting's name is still `detailed_design`.
  return {
    after: stopOf(after) ?? 'detailed_design',
    stoppedAt: view.state.park?.kind === 'stop_point' ? view.state.park.since : null,
    releasedAt: view.stopRelease?.at ?? null,
    releasedBy: view.stopRelease?.by ?? null,
  };
}
