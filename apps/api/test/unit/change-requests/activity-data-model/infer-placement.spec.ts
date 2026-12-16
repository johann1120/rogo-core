// Suite: unit (vitest project `default`, no Docker).
// The one inference rule (_plans/activity-data-model.md, 3.4): a record the workflow did not
// place goes to the step's latest round, or a new one when the gate cycle moved or a redo was
// applied since that round opened; a level under a new round is new and inherits its redo.

import { describe, expect, it } from 'vitest';

import {
  type InferenceLevel,
  inferPlacementPath,
  type KnownRound,
  parseLegacyStepKey,
  placementLevels,
} from '../../../../src/change-requests/core/domain/infer-placement.js';
import { buildDefaultDefinition } from '../../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

const T = (minute: number) => new Date(Date.UTC(2026, 10, 1, 10, minute));

const GATE: InferenceLevel = {
  stepKey: 'default-cr-3',
  kind: 'gate_cycle',
  stepIndex: 3,
  phaseNumber: null,
  phaseId: null,
};

const round = (number: number, gateCycle: number | null, minute: number): KnownRound => ({
  number,
  gateCycle,
  openedAt: T(minute),
});

describe('inferPlacementPath', () => {
  it('the first record of a step opens round 1, first', () => {
    expect(inferPlacementPath({ levels: [GATE], cycle: 1, rounds: [], redos: [] })).toEqual([
      { ...GATE, round: 1, gateCycle: 1, openedBy: 'first' },
    ]);
  });

  it('a later record at the same gate cycle with no redo since is in the latest round', () => {
    const [level] = inferPlacementPath({
      levels: [GATE],
      cycle: 2,
      rounds: [round(1, 1, 0), round(2, 2, 5)],
      redos: [],
    });
    expect(level).toEqual({ ...GATE, round: 2, gateCycle: 2 });
    expect(level?.openedBy).toBeUndefined();
  });

  it('a moved gate cycle opens the next round, a send-back', () => {
    expect(
      inferPlacementPath({ levels: [GATE], cycle: 2, rounds: [round(1, 1, 0)], redos: [] }),
    ).toEqual([{ ...GATE, round: 2, gateCycle: 2, openedBy: 'send_back' }]);
  });

  it('a redo applied since the latest round opened opens the next one, a redo with its request', () => {
    expect(
      inferPlacementPath({
        levels: [GATE],
        cycle: 1,
        rounds: [round(1, 1, 0), round(2, 2, 5)],
        redos: [
          { id: 'redo-old', appliedAt: T(1) },
          { id: 'redo-new', appliedAt: T(9) },
        ],
      }),
    ).toEqual([{ ...GATE, round: 3, gateCycle: 1, openedBy: 'redo', redoRequestId: 'redo-new' }]);
  });

  it('a redo older than the latest round, or applied after the record started, does not count', () => {
    const rounds = [round(1, 1, 5)];
    expect(
      inferPlacementPath({
        levels: [GATE],
        cycle: 1,
        rounds,
        redos: [{ id: 'r', appliedAt: T(1) }],
      })[0]?.round,
    ).toBe(1);
    expect(
      inferPlacementPath({
        levels: [GATE],
        cycle: 1,
        rounds,
        redos: [{ id: 'r', appliedAt: T(9) }],
        at: T(7),
      })[0]?.round,
    ).toBe(1);
  });

  it('a later round at cycle 1 with no redo to name is a redo with no request (a reset)', () => {
    expect(
      inferPlacementPath({ levels: [GATE], cycle: 1, rounds: [round(1, 3, 0)], redos: [] }),
    ).toEqual([{ ...GATE, round: 2, gateCycle: 1, openedBy: 'redo' }]);
  });

  it('a non-gate step keeps no gate cycle and is not split by the cycle', () => {
    const activity: InferenceLevel = { ...GATE, kind: 'activity' };
    expect(
      inferPlacementPath({ levels: [activity], cycle: 1, rounds: [round(1, null, 0)], redos: [] }),
    ).toEqual([{ ...activity, round: 1, gateCycle: null }]);
  });

  it('a phase step nests under the latest implementation and phase rounds', () => {
    const levels = placementLevels(null, {
      stepId: 'default-phase-2',
      phase: { number: 2, id: 'phase-row-2' },
    });
    if (levels === null) throw new Error('expected levels');
    const rounds: KnownRound[] = [
      {
        ...round(1, null, 0),
        children: {
          'phase-2': [{ ...round(1, null, 1), children: { 'default-phase-2': [round(1, 1, 2)] } }],
        },
      },
    ];
    expect(
      inferPlacementPath({ levels, cycle: 2, rounds, redos: [] }).map((l) => [
        l.stepKey,
        l.round,
        l.openedBy,
      ]),
    ).toEqual([
      [levels[0]?.stepKey, 1, undefined],
      ['phase-2', 1, undefined],
      ['default-phase-2', 2, 'send_back'],
    ]);
  });

  it('a redo since the implementation round opens new rounds all the way down, each the redo', () => {
    const levels = placementLevels(null, {
      stepId: 'default-phase-2',
      phase: { number: 1, id: 'phase-row-1' },
    });
    if (levels === null) throw new Error('expected levels');
    const rounds: KnownRound[] = [
      {
        ...round(1, null, 0),
        children: {
          'phase-1': [{ ...round(1, null, 1), children: { 'default-phase-2': [round(1, 1, 2)] } }],
        },
      },
    ];
    const path = inferPlacementPath({
      levels,
      cycle: 1,
      rounds,
      redos: [{ id: 'redo-1', appliedAt: T(4) }],
    });
    expect(path.map((l) => [l.round, l.openedBy, l.redoRequestId])).toEqual([
      [2, 'redo', 'redo-1'],
      [1, 'redo', 'redo-1'],
      [1, 'redo', 'redo-1'],
    ]);
  });
});

describe('placementLevels', () => {
  it('a CR step is one level, its kind and index from the definition', () => {
    const cr = buildDefaultDefinition('cr');
    const gate = cr.steps.find((step) => step.kind === 'gate_cycle');
    if (gate === undefined) throw new Error('expected a gate');
    expect(
      placementLevels(
        { cr, phase: buildDefaultDefinition('phase') },
        { stepId: gate.id, phase: null },
      ),
    ).toEqual([
      {
        stepKey: gate.id,
        kind: 'gate_cycle',
        stepIndex: gate.stepIndex,
        phaseNumber: null,
        phaseId: null,
      },
    ]);
  });

  it('a phase step is implementation → phase-<n> → the step, keyed by the phase number', () => {
    const implementation = buildDefaultDefinition('cr').steps.find(
      (step) => step.kind === 'child_workflow',
    );
    const levels = placementLevels(null, {
      stepId: 'default-phase-2',
      phase: { number: 3, id: 'phase-row' },
    });
    expect(levels?.map((l) => [l.stepKey, l.kind, l.phaseNumber, l.phaseId])).toEqual([
      [implementation?.id, 'child_workflow', null, null],
      ['phase-3', 'phase', 3, 'phase-row'],
      ['default-phase-2', expect.any(String), 3, 'phase-row'],
    ]);
  });
});

describe('parseLegacyStepKey', () => {
  it('reads a CR step, a phase step and a panel member back to the workflow step', () => {
    expect(
      parseLegacyStepKey('default-cr-3--solution_architect/cycle-2', 'solution_architect'),
    ).toEqual({ stepId: 'default-cr-3', phaseNumber: null, memberKey: null, cycle: 2 });
    expect(parseLegacyStepKey('phase-2--default-phase-2--developer/cycle-1', 'developer')).toEqual({
      stepId: 'default-phase-2',
      phaseNumber: 2,
      memberKey: null,
      cycle: 1,
    });
    expect(
      parseLegacyStepKey('default-cr-3--design_review_l2~m2/cycle-1', 'design_review_l2'),
    ).toEqual({ stepId: 'default-cr-3', phaseNumber: null, memberKey: 'm2', cycle: 1 });
  });

  it('refuses a key that is not the activity type’s', () => {
    expect(parseLegacyStepKey('default-cr-3--developer/cycle-1', 'cr_reviewer')).toBeNull();
    expect(parseLegacyStepKey('nonsense', 'developer')).toBeNull();
  });
});
