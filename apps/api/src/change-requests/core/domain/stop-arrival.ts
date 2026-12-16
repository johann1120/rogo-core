import type { CrProgressState } from '@rogo/api-schemas';

export interface StopArrival {
  generation: number;
  epoch: number;
  parkId: string;
}

export function stopArrivalOf(state: CrProgressState): StopArrival | null {
  return state.lifecycle.kind === 'active' &&
    state.park?.kind === 'stop_point' &&
    !state.control.stop.passed
    ? { generation: state.generation, epoch: state.control.stop.epoch, parkId: state.park.id }
    : null;
}

export function sameStopArrival(a: StopArrival | null, b: StopArrival | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.generation === b.generation &&
    a.epoch === b.epoch &&
    a.parkId === b.parkId
  );
}

// Claim metadata reserves resources; it never establishes workflow progress.
export function stopReleaseClaimOf(metadata: unknown): StopArrival | null {
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata)) return null;
  const claim = new Map<string, unknown>(Object.entries(metadata)).get('stopReleaseClaim');
  if (typeof claim !== 'object' || claim === null || Array.isArray(claim)) return null;
  const fields = new Map<string, unknown>(Object.entries(claim));
  const generation = fields.get('generation');
  const epoch = fields.get('epoch');
  const parkId = fields.get('parkId');
  return typeof generation === 'number' &&
    Number.isInteger(generation) &&
    generation >= 0 &&
    typeof epoch === 'number' &&
    Number.isInteger(epoch) &&
    epoch >= 0 &&
    typeof parkId === 'string' &&
    parkId !== ''
    ? { generation, epoch, parkId }
    : null;
}
