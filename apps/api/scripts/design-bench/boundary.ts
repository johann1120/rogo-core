// Whether a change request has passed a seed boundary (plan-review-on-the-shared-doer-reviewer-base
// 0.6): how the bench's driver stops a run at a point the workflow has no stop for — the planning
// suite's `plan_review`, the planner's review gate. The boundary is named as a seed is
// (`change-requests/core/seeds/boundaries.ts`); it is passed once the CR is on a later step, read
// as `cr-test` reads it for a seed: the step its status runs under, or the latest step any of its
// records belongs to. Pure, pinned by `design-bench-adapters.spec.ts`.

import type { WorkflowStepRow } from '../../src/change-requests/core/domain/workflow.js';
import {
  activityTypesOfStep,
  boundaryFor,
} from '../../src/change-requests/core/seeds/boundaries.js';

/** What the driver reads of a CR as it runs (its snapshot). */
export interface CrProgress {
  status: string;
  steps: readonly WorkflowStepRow[];
  // The activity type of every CR-level record it has.
  recordTypes: readonly string[];
}

export type BoundaryState =
  | { state: 'before' }
  | { state: 'passed' }
  // The CR ended (failed or cancelled) without passing it: its run reports why.
  | { state: 'ended' }
  | { state: 'unknown'; why: string };

const ENDED = new Set(['failed', 'cancelled']);

/** Where `progress` stands against the boundary named `name`. */
export function boundaryState(progress: CrProgress, name: string): BoundaryState {
  if (progress.status === 'completed') return { state: 'passed' };
  if (ENDED.has(progress.status)) return { state: 'ended' };
  // A definition with no steps yet is a CR not started: nothing to read.
  if (progress.steps.length === 0) return { state: 'before' };
  const boundary = boundaryFor(progress.steps, name);
  if (boundary === null) {
    return { state: 'unknown', why: `${name} is no seed boundary of this CR's definition` };
  }
  const fromStatus =
    progress.steps.find((step) => step.config.statusOnEntry === progress.status)?.stepIndex ?? -1;
  const stepOf = new Map<string, number>();
  for (const step of progress.steps) {
    for (const type of activityTypesOfStep(step)) stepOf.set(type, step.stepIndex);
  }
  const fromRecords = Math.max(-1, ...progress.recordTypes.map((type) => stepOf.get(type) ?? -1));
  return Math.max(fromStatus, fromRecords) > boundary.stepIndex
    ? { state: 'passed' }
    : { state: 'before' };
}
