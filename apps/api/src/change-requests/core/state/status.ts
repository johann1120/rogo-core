import type { CrProgressState, CrStatus } from '@rogo/api-schemas';

export function currentStepKey(state: CrProgressState): string | null {
  return state.position.phaseStepKey ?? state.position.crStepKey;
}

export function statusOf(state: CrProgressState): CrStatus {
  if (state.lifecycle.kind === 'terminal') return state.lifecycle.outcome;
  if (state.lifecycle.kind === 'draft') return 'draft';
  if (state.control.paused || state.park?.kind === 'stop_point') return 'paused';
  if (state.park !== null && state.park.kind !== 'preview_wait') {
    return state.park.kind === 'stepped_in' ? 'stepped_in' : 'blocked';
  }
  // Phase steps drive PhaseStatus; the enclosing CR child step owns public CrStatus.
  const key = state.position.crStepKey;
  const step = key === null ? undefined : new Map(Object.entries(state.steps)).get(key);
  return (
    step?.statusOnEntry ?? (state.position.phaseId === null ? 'requirements' : 'implementation')
  );
}
