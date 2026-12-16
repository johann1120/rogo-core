// The phase a record ran in, by number — read off the snapshot, so a ledger or a tab can title a
// phased doer's list without knowing how phases are stored.

import type { ActivityRecordRow, CrSnapshot } from './snapshotTypes';

/** The phase number of a record's phase; null for a CR-level record (or one not on the snapshot). */
export function phaseNumberOf(
  record: Pick<ActivityRecordRow, 'phaseId'>,
  snapshot: CrSnapshot | undefined,
): number | null {
  if (record.phaseId === null) return null;
  return snapshot?.phases.find((p) => p.phase.id === record.phaseId)?.phase.phaseNumber ?? null;
}
