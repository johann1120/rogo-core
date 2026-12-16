// A run's record in its change request's snapshot, by id, wherever it ran — one of the change
// request's own steps or a phase's: what the run's and the copy's views read the record's status
// and activity from.

import type { ActivityRecordRow, CrSnapshot } from '@/change-requests/lib/snapshotTypes';

export function runRecordOf(snapshot: CrSnapshot, recordId: string): ActivityRecordRow | undefined {
  return (
    snapshot.crActivityRecords.find((r) => r.id === recordId) ??
    snapshot.phases.flatMap((p) => p.activityRecords).find((r) => r.id === recordId)
  );
}
