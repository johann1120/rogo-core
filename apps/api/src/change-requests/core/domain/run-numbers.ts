// Every-run readers (_plans/activity-data-model.md 5.1): history that spans a change request's runs
// — timing, the documents tool — groups by run instead of merging them, each record labelled by its
// run's number. A record with no run (the intake, which sits outside runs, or a legacy record the
// backfill has not placed) has none, and sorts before run 1. Current-run readers use
// `run-history-scope.ts` instead.

import type { CrRun } from './run-history.js';

export type RunNumberOf = (runId: string | null | undefined) => number | null;

// The number of each of the change request's runs, by run id.
export function runNumbersOf(runs: readonly Pick<CrRun, 'id' | 'number'>[]): RunNumberOf {
  const numbers = new Map(runs.map((run) => [run.id, run.number]));
  return (runId) => (runId == null ? null : (numbers.get(runId) ?? null));
}

// Groups by run, keeping each run's own order: a stable sort on the run number alone (no run
// first), so whatever order the reader read in survives inside a run.
export function groupedByRun<T>(rows: readonly T[], runOf: (row: T) => number | null): T[] {
  return rows
    .map((row, index) => ({ row, index, run: runOf(row) ?? 0 }))
    .toSorted((a, b) => a.run - b.run || a.index - b.index)
    .map(({ row }) => row);
}
