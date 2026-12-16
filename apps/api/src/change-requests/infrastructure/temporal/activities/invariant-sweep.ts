// J4 — the activity behind the SCHEDULED invariant monitor. A Temporal Schedule
// triggers `invariantMonitorWorkflow`, which calls this activity to run the same
// `sweepInvariants()` the in-process monitor runs. Behind a Schedule it survives
// API restarts and is observable/controllable in Temporal (the in-process
// setInterval remains the other mode).

import { sweepInvariants } from '../../../../platform/features/invariants/invariantMonitor.js';

import { withActivity } from './_correlation.js';

export interface RunInvariantSweepInput {
  correlationId: string;
}

export interface RunInvariantSweepResult {
  scanned: number;
  crsWithViolations: number;
  violations: number;
}

export function runInvariantSweepFn(
  input: RunInvariantSweepInput,
): Promise<RunInvariantSweepResult> {
  return withActivity(input.correlationId, () => sweepInvariants());
}
