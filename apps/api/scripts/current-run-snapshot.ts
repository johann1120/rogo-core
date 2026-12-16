// The snapshot a harness reads over HTTP (`cr:test`, `cr:drive`), cut to the change request's
// current run (_plans/activity-data-model.md 5.1). The snapshot's flat lists — `crActivityRecords`
// and each live phase's `activityRecords` — carry every run's records, each with its `runId`; a
// progress line, a `findLast` by type or an assert on the PR's records is a question about the
// current run, so an earlier run's record must never answer it. The rule is the api's own
// (`run-history-scope.ts`): a change request that never had a run (or an api that serves no run
// history) keeps every record; one whose runs are all over (a stranded reset's draft: `runs`, no
// `currentRunId`) keeps only the records with no run; a record with no run (the intake, a legacy
// record) is always kept.

import { runScopeOf } from '../src/change-requests/core/domain/run-history-scope.js';

interface RunRecord {
  runId?: string | null;
}

interface RunSnapshot {
  currentRunId?: string | null;
  runs?: readonly unknown[];
  crActivityRecords: RunRecord[];
  phases?: { activityRecords: RunRecord[] }[];
}

// The same snapshot with only the current run's records in its flat lists; untouched when the
// change request never had a run.
export function currentRunSnapshot<S extends RunSnapshot>(snap: S): S {
  const scope = runScopeOf(snap.currentRunId ?? null, (snap.runs?.length ?? 0) > 0);
  if (!scope.hasRuns) return snap;
  const phases = snap.phases?.map((p) => ({
    ...p,
    activityRecords: p.activityRecords.filter((r) => scope.includes(r)),
  }));
  return {
    ...snap,
    crActivityRecords: snap.crActivityRecords.filter((r) => scope.includes(r)),
    ...(phases !== undefined && { phases }),
  };
}
