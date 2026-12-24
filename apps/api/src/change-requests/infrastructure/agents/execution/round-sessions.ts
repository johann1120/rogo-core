import type {
  RoundSessions,
  SessionSeat,
} from '../../../../agent-execution/core/domain/session-anchor.js';
import { getFrozenSettings } from '../../../../platform/core/ports/FrozenSettings.port.js';
import { nameBasedUuid } from '../../../../shared/core/domain/name-based-uuid.js';
import { roundSessionModeOf } from '../../../core/levels/session-continuity.js';
import { getCrStore } from '../../../core/ports/CrStore.port.js';

export function earlierRoundsOf(seat: SessionSeat): SessionSeat[] {
  const earlier: SessionSeat[] = [];
  for (let cycle = (seat.cycle ?? 1) - 1; cycle >= 1; cycle -= 1) earlier.push({ ...seat, cycle });
  return earlier;
}

export async function roundSessionsFor(seat: SessionSeat): Promise<RoundSessions | undefined> {
  const frozen = await getFrozenSettings().read(seat.changeRequestId);
  if (roundSessionModeOf(frozen, seat.activityType) !== 'resume') return undefined;
  return {
    earlier: earlierRoundsOf(seat),
    accepted: async (activityRecordId) => {
      const record = await getCrStore().attempts.get(activityRecordId);
      return record?.status === 'success';
    },
  };
}

export function keptCopyIdOf(seat: SessionSeat): string {
  return nameBasedUuid(
    'rogo:look-only-copy\0',
    `${seat.changeRequestId}/${seat.stepId}/run-${String(seat.run ?? 1)}`,
  );
}
