// Which run each record is in and which run is current, for the in-memory stores whose rows hang off
// a record (step-ins): their current-run readers keep the rows the Prisma adapters keep
// (activity-data-model 5.1, `inCurrentRun`). A spec wires it from the in-memory store (the CR store
// documents' runs, one-cr-store 6.1, and each record's run) or by hand.

import type { InMemoryStore } from '../../../../shared/core/ports/__fakes__/store.js';
import { inCurrentRun } from '../../domain/run-history-scope.js';

export interface FakeRecordRuns {
  currentRunId(changeRequestId: string): string | null;
  runOf(activityRecordId: string): string | null | undefined;
  // The CR has had a run; absent, only a current run says so.
  hasRuns?(changeRequestId: string): boolean;
}

// From the in-memory store: the CR's current run and whether it had any (its document), and each
// record's run.
export function recordRunsOf(store: InMemoryStore): FakeRecordRuns {
  return {
    currentRunId: (crId) => store.crDocuments.get(crId)?.view.currentRunId ?? null,
    runOf: (recordId) => store.activityRecords.get(recordId)?.runId,
    hasRuns: (crId) => (store.crDocuments.get(crId)?.view.runs ?? []).length > 0,
  };
}

// No lookup keeps every row, as a store without run history always did.
export function rowInCurrentRun(
  runs: FakeRecordRuns | undefined,
  row: { changeRequestId: string; activityRecordId: string },
): boolean {
  if (runs === undefined) return true;
  return inCurrentRun(
    runs.runOf(row.activityRecordId),
    runs.currentRunId(row.changeRequestId),
    runs.hasRuns?.(row.changeRequestId) ?? false,
  );
}
