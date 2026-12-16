// Where a change request is on the line (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6a "The current step"): the step read back from each record's step key, its
// station, its phase of the phases not superseded, its gate round of the
// gate's effective budget; and where the time went.

import { describe, expect, it } from 'vitest';

import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { gateBudgets } from '../../../src/change-requests/core/pipeline/gate-budget.js';
import {
  at,
  crFacts as baseCrFacts,
  recordFacts,
} from '../../../src/change-requests/core/pipeline/in-flight/__fakes__/build-facts.js';
import {
  currentStep,
  gateStep,
  placedRecords,
  stationHistory,
  stationSteps,
} from '../../../src/change-requests/core/pipeline/in-flight/current-step.js';
import type { ChangeRequestFacts } from '../../../src/change-requests/core/pipeline/in-flight/facts.js';
import { materializeCrFixture } from '../../_helpers/projected-cr-fixture.js';

function crFacts(overrides: Partial<ChangeRequestFacts> = {}): ChangeRequestFacts {
  const facts = baseCrFacts(overrides);
  const { projection } = materializeCrFixture({
    crId: facts.id,
    status: facts.status,
    definition: facts.definition,
    records: facts.records,
    phases: facts.phases,
    events: facts.parks,
    tickets: facts.tickets,
  });
  return { ...facts, projection };
}

const NAMES = new Map([
  ['solution_architect', 'Solution architect'],
  ['developer', 'Developer'],
  ['release_planner', 'Release planner'],
]);
const MIN = 60_000;

describe('the current step', () => {
  it('does not supply a current gate from defaults when the frozen gate was removed or renamed', () => {
    const cr = crFacts();
    const definition = cr.definition;
    const gate = definition?.cr.steps.find((step) => step.stepIndex === 3);
    if (definition === null || gate?.kind !== 'gate_cycle') throw new Error('fixture gate missing');
    const renamed = {
      ...gate,
      id: 'frozen-custom-review',
      config: { ...gate.config, producerActivityType: 'custom_architect', label: 'Frozen review' },
    };
    cr.definition = { ...definition, cr: { ...definition.cr, steps: [renamed] } };
    expect(gateStep(cr, { phaseId: null, producer: 'solution_architect' }, 3)).toBeNull();
    expect(gateStep(cr, { phaseId: null, producer: 'custom_architect' }, 3)).toEqual(
      renamed.config,
    );
    cr.definition = { ...definition, cr: { ...definition.cr, steps: [] } };
    expect(gateStep(cr, { phaseId: null, producer: 'solution_architect' }, 3)).toBeNull();
  });

  it.each([
    'cr',
    'phase',
  ] as const)('does not invent upcoming %s steps when that frozen definition is empty', (kind) => {
    const cr = crFacts(
      kind === 'cr'
        ? {}
        : {
            status: 'implementation',
            phases: [{ id: 'p1', number: 1, status: 'in_progress' }],
            records: [
              recordFacts('developer', 'phase-1--default-phase-1--developer/cycle-1', {
                phaseId: 'p1',
                status: 'in_progress',
              }),
            ],
          },
    );
    const current = currentStep(cr, NAMES);
    const definition = cr.definition;
    if (definition === null) throw new Error('definition missing');
    cr.definition =
      kind === 'cr'
        ? { ...definition, cr: { ...definition.cr, steps: [] } }
        : { ...definition, phase: { ...definition.phase, steps: [] } };
    expect(stationSteps(cr, current, NAMES)).toEqual([]);
  });

  it('reads a CR step from its step key: its station is its status on entry', () => {
    const cr = crFacts({
      records: [
        recordFacts('design_triage', 'default-cr-1--design_triage/cycle-1', { startedAt: at(2) }),
        recordFacts('solution_architect', 'default-cr-2--solution_architect/cycle-1', {
          status: 'in_progress',
          startedAt: at(4),
        }),
      ],
    });
    const step = currentStep(cr, NAMES);
    expect(step.station).toBe('design');
    expect(step.step).toEqual({ activityType: 'solution_architect', label: 'Solution architect' });
    expect(step.records.map((p) => p.record.activityType)).toEqual(['solution_architect']);
  });

  it('places a phase step at Build, its phase of the phases not superseded', () => {
    const cr = crFacts({
      status: 'implementation',
      phases: [
        { id: 'p1', number: 1, status: 'completed' },
        { id: 'p2', number: 2, status: 'in_progress' },
        { id: 'p3', number: 3, status: 'pending' },
      ],
      records: [
        recordFacts('developer', 'phase-2--default-phase-1--developer/cycle-1', {
          phaseId: 'p2',
          status: 'in_progress',
        }),
      ],
    });
    expect(currentStep(cr, NAMES)).toMatchObject({
      station: 'build',
      step: { activityType: 'developer', label: 'Developer', phase: { number: 2, of: 3 } },
    });
  });

  it('counts phase n of m after a redo superseded a generation', () => {
    // The redo re-entered the phases step: the facts carry only the new
    // generation, two phases, and a record of the old one keeps its number.
    const cr = crFacts({
      status: 'implementation',
      phases: [
        { id: 'new-1', number: 1, status: 'completed' },
        { id: 'new-2', number: 2, status: 'in_progress' },
      ],
      records: [
        recordFacts('developer', 'phase-3--default-phase-1--developer/cycle-1', {
          phaseId: 'old-3',
          startedAt: at(2),
        }),
        recordFacts('developer', 'phase-2--default-phase-1--developer/cycle-1', {
          phaseId: 'new-2',
          startedAt: at(9),
          status: 'in_progress',
        }),
      ],
    });
    expect(currentStep(cr, NAMES).step.phase).toEqual({ number: 2, of: 2 });
  });

  it('reads a gate round: the gate’s label, the cycle of its budget', () => {
    const cr = crFacts({
      status: 'design_review',
      records: [
        recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-2', {
          cycle: 2,
          status: 'in_progress',
        }),
      ],
    });
    expect(currentStep(cr, NAMES)).toMatchObject({
      station: 'design_review',
      step: {
        activityType: 'design_review_l2',
        label: 'Design review',
        cycle: { number: 2, of: 5 },
      },
    });
  });

  it('falls back to the step key’s round when the record states none', () => {
    const cr = crFacts({
      status: 'plan_review',
      records: [recordFacts('plan_review_l2', 'default-cr-7--plan_review_l2/cycle-3')],
    });
    expect(currentStep(cr, NAMES).step.cycle).toEqual({ number: 3, of: 5 });
  });

  it('keeps every validator of a round on one step', () => {
    const cr = crFacts({
      status: 'design_review',
      records: ['design_review_l2', 'design_review_security', 'design_review_ops'].map((type, i) =>
        recordFacts(type, `default-cr-3--${type}/cycle-1`, {
          cycle: 1,
          status: 'in_progress',
          startedAt: at(10 + i),
        }),
      ),
    });
    const step = currentStep(cr, NAMES);
    expect(step.records).toHaveLength(3);
    expect(step.step.label).toBe('Design review');
    expect(step.step.cycle).toEqual({ number: 1, of: 5 });
  });

  it('reads the projected allowance without recomputing it from assurance records', () => {
    const facts = crFacts({
      records: [
        recordFacts('design_triage', 'default-cr-1--design_triage/cycle-1', {
          outputData: { assuranceLevel: 1 },
        }),
      ],
    });
    const state = facts.projection?.state;
    if (state === undefined) throw new Error('fixture projection missing');
    const gate = state.gates['cr/default-cr-3'];
    if (gate === undefined) throw new Error('fixture gate missing');
    gate.roundAllowance = 9;
    expect(gateBudgets(state)).toContainEqual({
      stepId: 'default-cr-3',
      stepKey: 'cr/default-cr-3',
      maxCycles: 9,
      physicalCycle: 1,
      reviewRounds: 1,
      checkFailures: 0,
      baseRoundAllowance: null,
      roundAllowance: 9,
      checkAllowance: 5,
      exhaustedBudget: null,
      exhaustedResumeAt: null,
    });
  });

  it('places a seeded CR: the steps the seed copied in run on the code’s table', () => {
    // A seeded CR runs, and records, only the slice after its boundary; the
    // records of the steps before it were copied from the seed's run.
    const full = buildDefaultDefinition('cr');
    const slice = { ...full, steps: full.steps.filter((s) => s.stepIndex > 3) };
    const cr = crFacts({
      status: 'planning',
      definition: { cr: slice, phase: buildDefaultDefinition('phase') },
      records: [
        recordFacts('solution_architect', 'default-cr-2--solution_architect/cycle-1', {
          startedAt: at(2),
        }),
        recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-1', {
          startedAt: at(3),
        }),
        recordFacts('release_planner', 'default-cr-6--release_planner/cycle-1', {
          status: 'in_progress',
          startedAt: at(10),
        }),
      ],
    });
    expect(placedRecords(cr).map((p) => p.station)).toEqual(['design', 'design_review', 'plan']);
    expect(currentStep(cr, NAMES)).toMatchObject({
      station: 'plan',
      step: { activityType: 'release_planner', label: 'Release planner' },
    });
  });

  it('leaves the intake result a CR is made with off the line', () => {
    const cr = crFacts({ records: [recordFacts('request_intake', null, { startedAt: at(0) })] });
    expect(placedRecords(cr)).toEqual([]);
    expect(currentStep(cr, NAMES)).toMatchObject({
      station: 'design',
      step: { activityType: null, label: 'Design' },
    });
  });

  it('is the station of its status before a record of it has started', () => {
    const cr = crFacts({
      status: 'planning',
      records: [recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-1')],
    });
    expect(currentStep(cr, NAMES)).toMatchObject({
      station: 'plan',
      step: { activityType: null, label: 'Plan' },
      records: [],
    });
  });

  it('places a blocked CR at the step it stopped at, a draft at Queued, a completed one at Done', () => {
    const records = [recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-1')];
    expect(currentStep(crFacts({ status: 'blocked', records }), NAMES).station).toBe(
      'design_review',
    );
    expect(currentStep(crFacts({ status: 'draft', records: [] }), NAMES).station).toBe('queued');
    expect(currentStep(crFacts({ status: 'completed', records }), NAMES).station).toBe('done');
  });

  it('places a record written before step keys by its activity type', () => {
    const cr = crFacts({
      status: 'planning',
      records: [recordFacts('release_planner', null, { status: 'in_progress' })],
    });
    expect(currentStep(cr, NAMES)).toMatchObject({
      station: 'plan',
      step: { activityType: 'release_planner' },
    });
  });
});

describe('where the time went', () => {
  it('gives each station the time from its first record to the next station’s', () => {
    const cr = crFacts({
      status: 'plan_review',
      records: [
        recordFacts('design_triage', 'default-cr-1--design_triage/cycle-1', { startedAt: at(0) }),
        recordFacts('solution_architect', 'default-cr-2--solution_architect/cycle-1', {
          startedAt: at(5),
        }),
        recordFacts('design_review_l2', 'default-cr-3--design_review_l2/cycle-1', {
          startedAt: at(20),
        }),
        // A redo went back to design.
        recordFacts('solution_architect', 'default-cr-2--solution_architect/cycle-1', {
          startedAt: at(30),
        }),
        recordFacts('release_planner', 'default-cr-6--release_planner/cycle-1', {
          startedAt: at(40),
        }),
        recordFacts('plan_review_l2', 'default-cr-7--plan_review_l2/cycle-1', {
          startedAt: at(50),
        }),
      ],
    });
    expect(stationHistory(cr, placedRecords(cr), at(55))).toEqual([
      { station: 'design', ms: 30 * MIN },
      { station: 'design_review', ms: 10 * MIN },
      { station: 'plan', ms: 10 * MIN },
      { station: 'plan_review', ms: 5 * MIN },
    ]);
  });

  it('ends a completed CR’s time at its completion, and a draft’s is all queued', () => {
    const done = crFacts({
      status: 'completed',
      completedAt: at(12),
      records: [
        recordFacts('cr_closer', 'default-cr-12--cr_closer/cycle-1', { startedAt: at(10) }),
      ],
    });
    expect(stationHistory(done, placedRecords(done), at(60))).toEqual([
      { station: 'final_review', ms: 2 * MIN },
    ]);
    const draft = crFacts({ status: 'draft', createdAt: at(0) });
    expect(stationHistory(draft, [], at(7))).toEqual([{ station: 'queued', ms: 7 * MIN }]);
  });
});
