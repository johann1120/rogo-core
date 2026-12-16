import type { CrProgressPark } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import {
  placeFactsOfProgress,
  stationOfProgress,
} from '../../../src/change-requests/core/pipeline/in-flight/place-facts.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';

// The value, or a failed spec when it is absent.
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

const KEY = 'cr/current';
function active() {
  const state = createCrState({
    crId: 'position-cr',
    steps: {
      [KEY]: {
        stepIndex: 2,
        kind: 'activity',
        activityType: 'developer',
        statusOnEntry: 'implementation',
        status: 'running',
        cycle: 1,
      },
    },
  });
  state.position.crStepKey = KEY;
  return state;
}
type State = ReturnType<typeof active>;
// Changes the current step of `state` by `patch`.
function patchStep(state: State, patch: Partial<NonNullable<State['steps'][string]>>): void {
  // eslint-disable-next-line security/detect-object-injection -- KEY is the fixed key `active()` seeds
  state.steps[KEY] = { ...must(state.steps[KEY]), ...patch };
}
function park(
  kind: CrProgressPark['kind'],
  cause: CrProgressPark['cause']['kind'],
): CrProgressPark {
  return {
    id: 'park',
    kind,
    cause: { kind: cause, code: 'test' },
    reasonRef: null,
    stepKey: KEY,
    cycle: 1,
    since: '2026-11-10T00:00:00.000Z',
    allowedInputs: [],
    sourceRef: null,
  };
}

describe('persisted place facts shared with admission', () => {
  it('places design from the projected station before any stop arrival', () => {
    const state = active();
    patchStep(state, { statusOnEntry: 'requirements' });
    expect(stationOfProgress(state)).toBe('design');
    expect(placeFactsOfProgress(state).state).toBe('moving');
  });

  it('counts person waits, person pauses and step-ins as waiting', () => {
    const state = active();
    state.park = park('exhausted', 'person');
    expect(placeFactsOfProgress(state)).toEqual({
      station: 'build',
      state: 'yours',
      stepped: false,
    });
    state.park = park('stepped_in', 'person');
    expect(placeFactsOfProgress(state)).toEqual({
      station: 'build',
      state: 'yours',
      stepped: true,
    });
    state.park = null;
    state.control.paused = true;
    expect(placeFactsOfProgress(state).state).toBe('paused');
  });

  it('keeps a failed step stuck and a ticket waiting on its person', () => {
    const state = active();
    state.park = park('error', 'system');
    expect(placeFactsOfProgress(state).state).toBe('stuck');
    state.park = null;
    patchStep(state, { waitingRefs: { reviewer: { kind: 'ticket', id: 'ticket-1' } } });
    expect(placeFactsOfProgress(state).state).toBe('yours');
  });

  it('puts final review outside active implementation, and a revise back to build inside it', () => {
    const state = active();
    patchStep(state, { statusOnEntry: 'final_review' });
    expect(stationOfProgress(state)).toBe('final_review');
    patchStep(state, { statusOnEntry: 'implementation' });
    expect(stationOfProgress(state)).toBe('build');
  });

  it('uses the PipelineView quiet/stuck answer only at the same durable generation and sequence', () => {
    const state = active();
    const quiet = {
      state: 'stuck' as const,
      attention: null,
      since: '2026-11-10T00:00:00.000Z',
      positionVersion: { generation: state.generation, seq: state.seq },
    };
    expect(placeFactsOfProgress(state, quiet).state).toBe('stuck');
    expect(
      placeFactsOfProgress(state, {
        ...quiet,
        positionVersion: { ...quiet.positionVersion, seq: state.seq + 1 },
      }).state,
    ).toBe('moving');
    expect(
      placeFactsOfProgress(state, {
        ...quiet,
        positionVersion: { ...quiet.positionVersion, generation: state.generation + 1 },
      }).state,
    ).toBe('moving');
  });

  it('keeps fresh durable person pauses, stop arrivals and step-ins over a health snapshot', () => {
    const state = active();
    const moving = {
      state: 'moving' as const,
      attention: null,
      since: null,
      positionVersion: { generation: state.generation, seq: state.seq },
    };
    state.control.paused = true;
    expect(placeFactsOfProgress(state, moving).state).toBe('paused');
    state.control.paused = false;
    state.park = park('stop_point', 'person');
    expect(placeFactsOfProgress(state, moving).state).toBe('paused');
    state.park = park('stepped_in', 'person');
    expect(placeFactsOfProgress(state, moving)).toMatchObject({ state: 'yours', stepped: true });
  });
});
