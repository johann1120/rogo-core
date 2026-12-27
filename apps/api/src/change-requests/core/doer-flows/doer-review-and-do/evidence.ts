import { isRecord } from '@rogo/api-schemas/primitives';
import type { ActivityRecordRow } from '../../domain/activity-record.js';
import type { ExecuteActivityInput } from '../../domain/inputs/execution.js';
import { isReviewRevision } from '../../structured-contract/review-revision.js';

type Evidence = Pick<
  ActivityRecordRow,
  'id' | 'agentId' | 'activityType' | 'status' | 'inputData' | 'outputData' | 'deliveryError'
>;

export function assertTurnEvidence(
  input: ExecuteActivityInput,
  actorId: string,
  base: Evidence | null,
  verdict: Evidence | null,
  canned = false,
): void {
  const turn = input.flowTurn;
  if (!turn) return;
  if (
    !base?.agentId ||
    base.status !== 'success' ||
    base.deliveryError ||
    base.activityType !== turn.producer ||
    (base.agentId === actorId && !canned)
  )
    throw new Error('An independent reviewer and a delivered candidate are required');
  if (turn.role === 'review') {
    if (
      input.activityType !== turn.reviewer ||
      input.reviewed?.recordId !== base.id ||
      input.cycle !== turn.turn
    )
      throw new Error('Review candidate changed');
    return;
  }
  if (input.activityType !== turn.producer || input.cycle !== turn.turn + 1)
    throw new Error('Invalid publication turn');
  if (
    verdict?.id !== turn.revisionId ||
    verdict.activityType !== turn.reviewer ||
    verdict.status !== 'success' ||
    verdict.deliveryError ||
    verdict.agentId !== actorId ||
    !isReviewRevision(verdict.outputData)
  )
    throw new Error('Correction must belong to the reviewer who revised this version');
  const reviewed = verdict.inputData?.['reviewed'];
  const origin = verdict.inputData?.['flowTurn'];
  if (
    !isRecord(reviewed) ||
    reviewed['recordId'] !== base.id ||
    !isRecord(origin) ||
    origin['role'] !== 'review' ||
    origin['turn'] !== turn.turn ||
    origin['assignment'] !== turn.assignment
  )
    throw new Error('Correction verdict is stale');
}

export function reviewNoteOwners(
  attempts: readonly Pick<Evidence, 'id' | 'inputData' | 'status'>[],
  recordId?: string,
): string[] {
  if (!recordId) return [];
  const turn = attempts.find((row) => row.id === recordId)?.inputData?.['flowTurn'];
  const source = isRecord(turn) && turn['role'] === 'publish' ? turn['revisionId'] : undefined;
  const previous = attempts.find((row) => row.id === source)?.inputData?.['reviewed'];
  return attempts
    .filter((row) => {
      if (row.id === source) return true;
      const reviewed = row.inputData?.['reviewed'];
      const seat = row.inputData?.['flowTurn'];
      return (
        row.status === 'asked' &&
        isRecord(seat) &&
        seat['role'] === 'review' &&
        isRecord(reviewed) &&
        (reviewed['recordId'] === recordId ||
          (isRecord(previous) && reviewed['recordId'] === previous['recordId']))
      );
    })
    .map((row) => row.id);
}
