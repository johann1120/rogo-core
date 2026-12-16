// The stop point (_plans/mvp-rework/10-cr-orchestration.md, "Workflow edit — the stop point"): a
// change request started with `stopAfter` waits after that step's review gate until it is released
// for implementation. Pure: no command, safe in the workflow bundle.

import type { StopAfter } from '../../../core/domain/stop-point.js';
import type { WorkflowStepRow } from '../../../core/domain/workflow.js';

// The loop position the run stops in front of: the one after the last row whose activity, or whose
// gate's producer, is `stopAfter` — after the detailed design's review gate, before planning. Null
// when no row names it (a seeded slice that starts past it, or a definition frozen before the
// design split): such a run has no stop to wait at.
//
// Where the triage's depth skips those rows (`minimal`, design-levels-adoption 9.1) the position is
// the same: the skipped rows are marked `skipped` and never entered, so the first row the run
// enters at or past it is the planner, right after the high-level design's review — a `minimal`
// change request stopped after `detailed_design` stops after the design review.
export function stopIndexOf(
  steps: readonly WorkflowStepRow[],
  stopAfter: StopAfter,
): number | null {
  let last = -1;
  steps.forEach((step, position) => {
    const names =
      step.kind === 'activity'
        ? step.activityType === stopAfter
        : step.kind === 'gate_cycle' && step.config.producerActivityType === stopAfter;
    if (names) last = position;
  });
  return last === -1 ? null : last + 1;
}
