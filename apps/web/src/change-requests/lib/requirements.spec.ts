// Pure-logic spec — no jsdom needed.

import type {
  SubmitAssessmentInput,
  SubmitDesignInput,
  SubmitReleasePlanInput,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { phase, record, snapshot } from '../../shared/lib/__fixtures__/snapshot';
import {
  derivedRequirementsOf,
  requirementAssignment,
  requirementById,
  requirementsOf,
} from './requirements';

function assessmentPayload(over?: Partial<SubmitAssessmentInput>): SubmitAssessmentInput {
  return {
    request: { restated: ['Do the thing'], kind: 'feature' },
    verdict: { outcome: 'proceed', reason: ['Clear ask'] },
    requirements: [
      {
        id: 'R1',
        title: 'Do the thing',
        type: 'functional',
        statement: ['The system shall do the thing.'],
        acceptanceCriteria: [{ id: 'R1-AC1', criterion: 'It does the thing', shape: 'example' }],
      },
    ],
    smells: [],
    decisions: [],
    scope: { in: ['the thing'], out: [] },
    areas: [{ area: 'unmapped', role: 'primary', reason: 'no map yet' }],
    constraints: [],
    openQuestions: [],
    ...over,
  };
}

function releasePlanPayload(over?: Partial<SubmitReleasePlanInput>): SubmitReleasePlanInput {
  return {
    summary: ['One phase delivers the thing.'],
    phases: [
      {
        id: 'P1',
        title: 'Do the thing',
        delivers: ['The thing gets done'],
        files: [],
        after: [],
        beyondCode: [],
        satisfies: ['R1'],
        steps: [],
        createsFunctionalAreas: [],
      },
    ],
    documentConformance: [],
    ...over,
  };
}

function intakeRecord(over?: Partial<SubmitAssessmentInput>) {
  return record({
    activityType: 'request_intake',
    outputData: { payload: assessmentPayload(over) },
  });
}

function planRecord(over?: Partial<SubmitReleasePlanInput>) {
  return record({
    activityType: 'release_planner',
    outputData: { payload: releasePlanPayload(over) },
  });
}

function designPayload(over?: Partial<SubmitDesignInput>): SubmitDesignInput {
  return {
    depth: 'minimal',
    context: ['A small fix to the entry point.'],
    goals: ['Fix the off-by-one in the dispatcher.'],
    approach: { summary: ['Adjust the loop bound.'], narrative: 'Stop one iteration earlier.' },
    components: [
      {
        name: 'Entry point',
        change: 'modified',
        responsibility: ['Dispatch the named operation.'],
        citations: [{ path: 'src/index.js', justification: 'Dispatches by name.' }],
      },
    ],
    assumptions: { none: true, reason: ['Nothing needed clarifying.'] },
    derivedRequirements: [
      {
        id: 'D1',
        statement: ['Amounts round to the nearest cent.'],
        rationale: 'Money must never carry fractional cents past this boundary.',
        fromDecisionId: 'DEC-1',
      },
    ],
    ...over,
  } as SubmitDesignInput;
}

function designRecord(over?: Partial<SubmitDesignInput>) {
  return record({
    activityType: 'solution_architect',
    outputData: { payload: designPayload(over) },
  });
}

describe('requirementsOf', () => {
  it('returns [] when no intake record exists', () => {
    expect(requirementsOf(snapshot())).toEqual([]);
  });

  it('returns the requirements array from the latest request_intake record', () => {
    const snap = snapshot({ crActivityRecords: [intakeRecord()] });
    expect(requirementsOf(snap)).toEqual(assessmentPayload().requirements);
  });

  it('returns [] when the latest intake payload fails to parse', () => {
    const snap = snapshot({
      crActivityRecords: [record({ activityType: 'request_intake', outputData: { payload: {} } })],
    });
    expect(requirementsOf(snap)).toEqual([]);
  });
});

describe('requirementById', () => {
  it('finds an original requirement by id', () => {
    const snap = snapshot({ crActivityRecords: [intakeRecord()] });
    const detail = requirementById(snap, 'R1');
    expect(detail?.kind).toBe('assessment');
    expect(detail?.requirement.statement).toEqual(['The system shall do the thing.']);
  });

  it('finds a design-derived requirement by id', () => {
    const snap = snapshot({ crActivityRecords: [designRecord()] });
    const detail = requirementById(snap, 'D1');
    expect(detail?.kind).toBe('derived');
    expect(detail?.requirement.statement).toEqual(['Amounts round to the nearest cent.']);
  });

  it('returns null for an unknown id', () => {
    const snap = snapshot({ crActivityRecords: [intakeRecord()] });
    expect(requirementById(snap, 'R99')).toBeNull();
  });
});

describe('derivedRequirementsOf', () => {
  it('returns [] when no design record exists', () => {
    expect(derivedRequirementsOf(snapshot())).toEqual([]);
  });

  it('collects derived requirements from a CR-level design record', () => {
    const snap = snapshot({ crActivityRecords: [designRecord()] });
    expect(derivedRequirementsOf(snap)).toEqual([
      {
        id: 'D1',
        statement: ['Amounts round to the nearest cent.'],
        rationale: 'Money must never carry fractional cents past this boundary.',
        fromDecisionId: 'DEC-1',
      },
    ]);
  });

  it('collects derived requirements from a phase-level design record', () => {
    const snap = snapshot({
      crActivityRecords: [],
      phases: [{ phase: phase({ phaseNumber: 1 }), activityRecords: [designRecord()] }],
    });
    expect(derivedRequirementsOf(snap).map((d) => d.id)).toEqual(['D1']);
  });
});

describe('requirementAssignment', () => {
  it('returns satisfied with the phase number and title when a phase satisfies the id', () => {
    const snap = snapshot({
      crActivityRecords: [planRecord()],
      phases: [
        { phase: phase({ phaseNumber: 1, phaseName: 'Do the thing' }), activityRecords: [] },
      ],
    });
    expect(requirementAssignment(snap, 'R1')).toEqual({
      kind: 'satisfied',
      phaseNumber: 1,
      title: 'Do the thing',
    });
  });

  it('returns unassigned when a valid plan exists but no phase names the id', () => {
    const snap = snapshot({
      crActivityRecords: [planRecord()],
      phases: [
        { phase: phase({ phaseNumber: 1, phaseName: 'Do the thing' }), activityRecords: [] },
      ],
    });
    expect(requirementAssignment(snap, 'R2')).toEqual({ kind: 'unassigned' });
  });

  // settings-registry 5.1: a stored plan is read at the fixed ceiling, not the submit cap, so a
  // plan accepted under a raised cap (8 `does` entries) still assigns its requirements.
  it('reads a stored plan whose step holds 8 `does` entries', () => {
    const [onlyPhase] = releasePlanPayload().phases;
    if (onlyPhase === undefined) throw new Error('fixture has no phase');
    const snap = snapshot({
      crActivityRecords: [
        planRecord({
          phases: [
            {
              ...onlyPhase,
              steps: [
                {
                  id: 'S1',
                  title: 'Do the thing',
                  does: Array.from({ length: 8 }, (_, i) => `Action ${String(i + 1)}.`),
                  files: [],
                  doneMeans: ['The thing is done.'],
                  after: [],
                },
              ],
            },
          ],
        }),
      ],
      phases: [
        { phase: phase({ phaseNumber: 1, phaseName: 'Do the thing' }), activityRecords: [] },
      ],
    });
    expect(requirementAssignment(snap, 'R1')).toEqual({
      kind: 'satisfied',
      phaseNumber: 1,
      title: 'Do the thing',
    });
  });

  it('returns no-plan when there is no release_planner record at all', () => {
    expect(requirementAssignment(snapshot(), 'R1')).toEqual({ kind: 'no-plan' });
  });

  it('returns no-plan when the release_planner payload fails to parse', () => {
    const snap = snapshot({
      crActivityRecords: [record({ activityType: 'release_planner', outputData: { payload: {} } })],
    });
    expect(requirementAssignment(snap, 'R1')).toEqual({ kind: 'no-plan' });
  });
});
