import type { CrProgressState } from '@rogo/api-schemas';
import { DomainError } from '../../../../shared/core/domain/errors.js';
import type { RedoPhaseEffects } from '../../ports/PhaseService.port.js';
import type { RedoRequest } from '../../ports/RedoRequests.port.js';

export class StaleRedoPhaseEffectsError extends DomainError {
  constructor() {
    super('Redo phase effects no longer own the cleared checkpoint');
    this.name = 'StaleRedoPhaseEffectsError';
  }
}

// Called under the owning adapters' atomic redo/CR boundary, before any phase write.
// An already committed stamp authorizes no further writes, even after work advances.
export function redoPhaseEffectsPending(
  crId: string,
  request: RedoRequest | null,
  state: CrProgressState | null,
  effects: RedoPhaseEffects,
): boolean {
  const owner = effects.owner;
  if (request?.id !== owner.requestId || request.changeRequestId !== crId)
    throw new StaleRedoPhaseEffectsError();
  if (request.outcome === 'superseded') throw new StaleRedoPhaseEffectsError();
  if (request.phasesSupersededAt !== null) return false;
  if (
    request.appliedAt !== null ||
    state?.crId !== crId ||
    state.lifecycle.kind !== 'active' ||
    state.generation !== owner.generation ||
    state.executionEpoch !== owner.executionEpoch ||
    state.seq < owner.seq ||
    state.park !== null ||
    state.position.cycle !== 0 ||
    (state.position.phaseStepKey ?? state.position.crStepKey) !== owner.targetStepKey
  )
    throw new StaleRedoPhaseEffectsError();
  const step = new Map(Object.entries(state.steps)).get(owner.targetStepKey);
  if (
    step?.status !== 'pending' ||
    step.stepIndex !== request.stepIndex ||
    state.position.phaseId !== request.phaseId
  )
    throw new StaleRedoPhaseEffectsError();
  const phases = new Map(state.phases.map((phase) => [phase.id, phase]));
  const superseded = new Set(effects.supersededPhaseIds);
  if (
    effects.supersededPhaseIds.some((id) => phases.has(id)) ||
    effects.resetPhaseIds.some((id) => !superseded.has(id) && phases.get(id)?.status !== 'pending')
  )
    throw new StaleRedoPhaseEffectsError();
  return true;
}
