// Whether the change request is past development — what puts the Files
// changed tab in the plan panel: its first phase's developer step is done by
// the derived state (never by the raw status: `'completed'` is not an
// `AgentStatus`, and a delivered-invalid run is not done), or that phase has
// committed.

import { withoutPanelMembers } from './panel';
import { type RunTreeSource, runTreeReader } from './runTree';
import type { CrSnapshot } from './snapshotTypes';
import { deriveStepState } from './stepState';

const DEVELOPER_STEP = 'developer';

// The developer's records are the current run's (`runTree.ts`).
export function developmentDone(
  snapshot: Pick<CrSnapshot, 'openTickets'> & RunTreeSource,
): boolean {
  const first = snapshot.phases.toSorted((a, b) => a.phase.phaseNumber - b.phase.phaseNumber)[0];
  if (first === undefined) return false;
  if (first.phase.commitSha !== null) return true;
  const record =
    withoutPanelMembers(
      runTreeReader(snapshot)
        .currentRunRecords(first.phase.id)
        .filter((r) => r.activityType === DEVELOPER_STEP),
    ).at(-1) ?? null;
  const ticketOpen = snapshot.openTickets.some(
    (t) => t.activityType === DEVELOPER_STEP && t.phaseId === first.phase.id,
  );
  return deriveStepState(record, ticketOpen).kind === 'done';
}
