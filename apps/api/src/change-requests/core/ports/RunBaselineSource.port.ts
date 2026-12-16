// The rows the run baselines count (_plans/activity-view-rework/implementation-plan.md, 5.1): the
// runs started in a window that have ended, or whose change request completed, with their steps
// (nested ones too), their rounds, the records placed in them, and those records' agent sessions
// and model requests — what `recordCostsOf` prices a record from. One read for the window, a fixed
// number of queries whatever it holds; `runBaselinesOf` (`core/run-history/baselines.ts`) counts.

import type { RunBaselineWindow } from '../run-history/baselines.js';

export interface IRunBaselineSource {
  // Runs with `from <= started_at <= to`.
  runsStartedBetween(from: Date, to: Date): Promise<RunBaselineWindow>;
}

let impl: IRunBaselineSource | undefined;
export function registerRunBaselineSource(value: IRunBaselineSource): void {
  impl = value;
}
export function getRunBaselineSource(): IRunBaselineSource {
  if (impl === undefined) throw new Error('IRunBaselineSource not wired.');
  return impl;
}
export function resetRunBaselineSource(): void {
  impl = undefined;
}
