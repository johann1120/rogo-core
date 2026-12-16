// Every active position and park projects to the public status vocabulary through CrProgressState.
import { CR_STATUSES, type CrProgressState } from '@rogo/api-schemas';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { createCrState, statusOf } from '../../../src/change-requests/core/state/index.js';

const steps = buildDefaultDefinition('cr').steps;
const positions = fc.record({
  index: fc.integer({ min: -1, max: steps.length - 1 }),
  parked: fc.boolean(),
  steppedIn: fc.boolean(),
  paused: fc.boolean(),
});
function active(view: {
  index: number;
  parked: boolean;
  steppedIn: boolean;
  paused: boolean;
}): CrProgressState {
  const state = createCrState({ crId: 'cr' });
  state.control.paused = view.paused;
  state.control.pausedSince = view.paused ? new Date(0).toISOString() : null;
  const row = steps.at(view.index);
  if (view.index < 0 || row === undefined) return state;
  const key = `cr/${row.id}`;
  state.steps = {
    [key]: {
      stepIndex: row.stepIndex,
      kind: row.kind,
      statusOnEntry: row.config.statusOnEntry ?? 'design',
      activityType: row.activityType,
      status: 'running',
      cycle: 1,
    },
  };
  state.position.crStepKey = key;
  state.position.crStepIndex = row.stepIndex;
  state.position.cycle = 1;
  if (view.parked)
    state.park = {
      id: 'park',
      kind: view.steppedIn ? 'stepped_in' : 'error',
      cause: { kind: 'person', code: 'test' },
      reasonRef: null,
      stepKey: key,
      cycle: 1,
      since: '2026-10-23T12:00:00.000Z',
      allowedInputs: view.steppedIn ? ['carry_on'] : ['resume'],
      sourceRef: null,
    };
  return state;
}

describe('statusOf — compact CR state', () => {
  it('every CR row declares its public status', () => {
    for (const row of steps) expect(row.config.statusOnEntry).toBeDefined();
  });
  it('every active position has one pure public status', () => {
    fc.assert(
      fc.property(positions, (view) => {
        const state = active(view);
        expect(CR_STATUSES).toContain(statusOf(state));
        expect(statusOf(state)).toBe(statusOf(structuredClone(state)));
      }),
      { numRuns: 500 },
    );
  });
  it('pause precedes the active park, whose identity precedes the step', () => {
    fc.assert(
      fc.property(positions, (view) => {
        const state = active(view);
        if (view.paused) expect(statusOf(state)).toBe('paused');
        else if (state.park !== null)
          expect(statusOf(state)).toBe(view.steppedIn ? 'stepped_in' : 'blocked');
        else if (view.index < 0) expect(statusOf(state)).toBe('requirements');
        else expect(statusOf(state)).toBe(steps.at(view.index)?.config.statusOnEntry);
      }),
    );
  });
  it('terminal outcome takes precedence and does not depend on a live step', () => {
    const state = active({ index: 1, parked: false, steppedIn: false, paused: true });
    state.lifecycle = {
      kind: 'terminal',
      outcome: 'completed',
      at: '2026-10-23T12:00:00.000Z',
      evidenceRefs: [],
      retiredParkRef: null,
    };
    expect(statusOf(state)).toBe('completed');
  });
});
