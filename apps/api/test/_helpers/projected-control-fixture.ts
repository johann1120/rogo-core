import type { InMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

// Explicit declaration of workflow control flags in control-route scenarios.
export function setProjectedControlFixture(
  store: InMemoryStore,
  crId: string,
  over: { isPaused?: boolean; resumeRequested?: boolean },
): void {
  const projection = store.crProjections.get(crId);
  if (projection === undefined) throw new Error('Missing declared CR projection');
  const state = projection.state;
  state.control.paused = over.isPaused ?? false;
  state.control.pausedSince = state.control.paused ? projection.updatedAt : null;
  state.inputs =
    over.resumeRequested === true
      ? [
          {
            id: 'fixture-pending-resume',
            kind: 'resume',
            generation: state.generation,
            source: { kind: 'control', id: 'fixture-pending-resume' },
            parkId: state.park?.id ?? null,
            position: {
              stepKey: state.park?.stepKey ?? state.position.crStepKey,
              cycle: state.position.cycle,
              seq: state.seq,
            },
          },
        ]
      : [];
}
