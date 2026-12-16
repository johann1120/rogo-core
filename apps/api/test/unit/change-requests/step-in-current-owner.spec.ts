import type { CrState, CrStatePark, CrStateStep, CrStepKey } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { StepInRow } from '../../../src/change-requests/core/ports/StepIns.port.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { stepInStillOwned } from '../../../src/change-requests/core/step-in/current-owner.js';

const CR = 'current-cr';
const RECORD = 'stopped-record';
const AT = '2026-10-23T12:00:00.000Z';

function fixture(phaseId: string | null = null) {
  const key: CrStepKey = phaseId === null ? 'cr/review' : `phase:${phaseId}/review`;
  // The snapshot's step: its records read from their placement (one-cr-store 8.4).
  const step: CrStateStep = {
    stepIndex: 2,
    kind: 'gate_cycle',
    activityType: null,
    statusOnEntry: 'design_review',
    status: 'running',
    cycle: 2,
    recordIds: [RECORD],
  };
  const state: CrState = {
    ...createCrState({ crId: CR }),
    steps: { [key]: step },
    gates: {},
    park: null,
    position: {
      crStepKey: phaseId === null ? key : 'cr/phases',
      crStepIndex: 2,
      phaseId,
      phaseIndex: phaseId === null ? -1 : 0,
      phaseStepKey: phaseId === null ? null : key,
      phaseStepIndex: phaseId === null ? -1 : 2,
      activityType: 'other_parallel_reviewer',
      cycle: 2,
      gateAt: 'validators',
    },
  };
  const row: StepInRow = {
    id: 'step-in',
    changeRequestId: CR,
    activityRecordId: RECORD,
    stepKey: `${phaseId === null ? '' : 'phase-1--'}review--design_review_l2/cycle-2`,
    phaseId,
    mode: 'steer',
    requestedBy: 'person',
    conversationId: null,
    outcome: 'stopped',
    anchor: null,
    requestedAt: new Date(AT),
    stoppedAt: new Date(AT),
    endedAt: null,
    stopWaitMs: 0,
    carryOnMessage: null,
    carriedOnBy: null,
    carriedOnAt: null,
    carryOnRecordId: null,
    carryOnResumed: null,
  };
  return {
    state,
    row,
    step,
    // A throw is a rejection, as the read it stands in for.
    owned: async () => {
      await Promise.resolve();
      return stepInStillOwned(state, row);
    },
  };
}
function park(kind: CrStatePark['kind'], stepKey: CrStepKey): CrStatePark {
  return {
    recordIds: [],
    id: 'park',
    kind,
    stepKey,
    cycle: 2,
    cause: { kind: 'work', code: 'failed' },
    reasonRef: null,
    since: AT,
    allowedInputs: ['redo'],
    sourceRef: null,
  };
}

describe('stepInStillOwned', () => {
  it('uses exact current step membership regardless of the last selected parallel activity', async () => {
    const h = fixture();
    expect(await h.owned()).toBe(true);
  });
  it('does not own a record its step does not name, though its cycle matches', async () => {
    const h = fixture('phase-a');
    h.step.recordIds = ['another-attempt'];
    expect(await h.owned()).toBe(false);
  });
  it('does not borrow a matching record from an earlier canonical step', async () => {
    const h = fixture();
    h.state.steps['cr/next'] = { ...h.step, stepIndex: 3, recordIds: [] };
    h.state.position.crStepKey = 'cr/next';
    h.state.position.crStepIndex = 3;
    expect(await h.owned()).toBe(false);
  });
  it('requires the exact phase even when the template, cycle and record coincide', async () => {
    const h = fixture('phase-a');
    h.row.phaseId = 'phase-b';
    expect(await h.owned()).toBe(false);
  });
  it('retires a stopped attempt in a newer physical cycle but keeps its unclaimed carried-on successor', async () => {
    const h = fixture();
    h.state.position.cycle = 3;
    expect(await h.owned()).toBe(false);
    h.row.outcome = 'carried_on';
    expect(await h.owned()).toBe(true);
  });
  it.each([
    'stopped',
    'carried_on',
  ] as const)('keeps the blocked, park-free %s handoff checkpoint', async (outcome) => {
    const h = fixture();
    h.row.outcome = outcome;
    h.step.status = 'blocked';
    expect(await h.owned()).toBe(true);
  });
  it.each([
    'error',
    'exhausted',
  ] as const)('does not retain a row through an unrelated %s park', async (kind) => {
    const h = fixture();
    h.state.park = park(kind, 'cr/review');
    expect(await h.owned()).toBe(false);
    h.step.status = 'blocked';
    expect(await h.owned()).toBe(false);
  });
  it.each([
    'verdict_wait',
    'ask_wait',
  ] as const)('keeps its current running owner while a sibling has a %s park', async (kind) => {
    const h = fixture();
    h.state.park = park(kind, 'cr/review');
    expect(await h.owned()).toBe(true);
  });
  it.each([
    'success',
    'cancelled',
    'skipped',
  ] as const)('retires a %s step despite retained historical record membership', async (status) => {
    const h = fixture();
    h.step.status = status;
    expect(await h.owned()).toBe(false);
  });
  it('honors an exact stepped-in sourceRefs entry without selecting a different row’s primary source', async () => {
    const h = fixture();
    h.step.status = 'blocked';
    h.step.recordIds = [];
    h.state.park = {
      ...park('stepped_in', 'cr/review'),
      sourceRef: { kind: 'step_in', id: 'other-step-in' },
      sourceRefs: [{ kind: 'step_in', id: h.row.id }],
    };
    expect(await h.owned()).toBe(true);
  });
  it('does not retain a row for a terminal CR even when its historical park names that row', async () => {
    const h = fixture();
    h.state.park = {
      ...park('stepped_in', 'cr/review'),
      sourceRef: { kind: 'step_in', id: h.row.id },
    };
    h.state.lifecycle = {
      kind: 'terminal',
      outcome: 'cancelled',
      at: AT,
      evidenceRefs: [],
      retiredParkRef: null,
    };
    expect(await h.owned()).toBe(false);
  });
  it('rejects a foreign CR checkpoint', async () => {
    const h = fixture();
    h.state.crId = 'other-cr';
    await expect(h.owned()).rejects.toThrow('another CR');
  });
});
