// The persisted part of a CR's position, also read inside release admission. The Dashboard
// enriches it with health/timing; those enrichments never turn a person wait into active capacity.
import {
  type CrProgressState,
  type InFlightState,
  type StationId,
  stationOfStatus,
} from '@rogo/api-schemas';
import type { PipelineState } from '../../ports/PipelineView.port.js';
import { currentStepKey, statusOf } from '../../state/status.js';

export function stationOfProgress(state: CrProgressState): StationId {
  if (state.lifecycle.kind === 'draft') return 'queued';
  if (state.lifecycle.kind === 'terminal') return 'done';
  if (state.position.phaseId !== null) return 'build';
  const key = currentStepKey(state);
  const step = key === null ? undefined : new Map(Object.entries(state.steps)).get(key);
  return stationOfStatus(step?.statusOnEntry ?? statusOf(state)) ?? 'design';
}

export function placeFactsOfProgress(
  state: CrProgressState,
  snapshot?: PipelineState,
): { station: StationId; state: InFlightState; stepped: boolean } {
  const station = stationOfProgress(state);
  const stepped = state.park?.kind === 'stepped_in';
  if (state.lifecycle.kind === 'draft') return { station, state: 'queued', stepped };
  if (state.lifecycle.kind === 'terminal') return { station, state: 'done', stepped };
  if (state.control.paused || state.park?.kind === 'stop_point')
    return { station, state: 'paused', stepped };
  if (stepped || state.park?.cause.kind === 'person') return { station, state: 'yours', stepped };
  if (state.park !== null && state.park.kind !== 'preview_wait')
    return { station, state: 'stuck', stepped };
  const key = currentStepKey(state);
  const step = key === null ? undefined : new Map(Object.entries(state.steps)).get(key);
  const waiting = Object.values(step?.waitingRefs ?? {}).some(
    (ref) => ref.kind === 'ticket' || ref.kind === 'ask',
  );
  if (waiting) return { station, state: 'yours', stepped };
  const version = snapshot?.positionVersion;
  const current = version?.generation === state.generation && version.seq === state.seq;
  return { station, state: current ? (snapshot?.state ?? 'moving') : 'moving', stepped };
}
