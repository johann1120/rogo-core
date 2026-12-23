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

const liveWaits = new Set(['verdict_wait', 'ask_wait', 'preview_wait']);

export function stepEntry(state: CrProgressState, key: string) {
  const step = new Map(Object.entries(state.steps)).get(key);
  const live = state.park !== null && liveWaits.has(state.park.kind);
  const afterPark = !live && (step?.status === 'blocked' || step?.status === 'failed');
  return {
    afterPark,
    wait: state.park !== null && !live,
    restore: afterPark && state.park?.stepKey === key && currentStepKey(state) === key,
  };
}

export function startStep(state: CrProgressState, key: string) {
  const step = new Map(Object.entries(state.steps)).get(key);
  if (step === undefined || state.park !== null || state.control.paused)
    throw new Error(`cannot enter step ${key}`);
  step.status = 'running';
  step.cycle = Math.max(1, step.cycle);
  return step;
}
