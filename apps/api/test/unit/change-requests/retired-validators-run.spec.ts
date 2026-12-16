// A retired design lens's records keep their place in the gate the CR page reads
// (_plans/obligation-list-review-and-scoped-revision.md, 1.4). The snapshot serves the gate's
// validators off the definition the CR is read with; when that definition names no lenses (a
// draft or a seeded CR's rehydrated steps, read with today's tables) a lens round on the CR's
// records must still be counted in its round — so `withRetiredValidatorsRun` puts the lens back,
// at the levels it ran at and after the level's reviewer, exactly when a record names it.

import { describe, expect, it } from 'vitest';

import type { WorkflowDefinitionRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  type RecordNamingValidators,
  withRetiredValidatorsRun,
} from '../../../src/change-requests/core/pipeline/retired-validators-run.js';

const DESIGN_GATE = 'default-cr-3';

function designGateOf(definition: WorkflowDefinitionRow) {
  const gate = definition.steps.find((s) => s.id === DESIGN_GATE);
  if (gate?.kind !== 'gate_cycle') throw new Error('the CR table has no design gate');
  return gate.config;
}

function run(activityType: string, parameters?: Record<string, unknown>): RecordNamingValidators {
  return { activityType, inputData: parameters === undefined ? null : { parameters } };
}

describe('a retired lens is read in the round it ran in', () => {
  it("puts a lens that ran back into the design gate, after each level's reviewer", () => {
    const records = [
      run('design_triage'),
      run('solution_architect'),
      run('design_review_l2', { cycle: 1, assuranceLevel: 2 }),
      run('design_review_security', { cycle: 1, assuranceLevel: 2 }),
    ];
    const gate = designGateOf(withRetiredValidatorsRun(buildDefaultDefinition('cr'), records));
    expect(gate.validatorsByLevel).toEqual({
      1: ['design_review_l1'],
      2: ['design_review_l2', 'design_review_security'],
      3: ['design_review_l3', 'design_review_security'],
    });
    expect(gate.validatorActivityTypes).toContain('design_review_security');
  });

  it('puts back a lens a round left out by name, so its "not needed" still reads', () => {
    const records = [
      run('design_review_l3', {
        cycle: 1,
        assuranceLevel: 3,
        skippedLenses: [
          { activityType: 'design_review_cost', reason: 'no new spend' },
          { activityType: 'design_review_ops', reason: 'no runtime change' },
        ],
      }),
      run('design_review_cost', { cycle: 2, assuranceLevel: 3 }),
    ];
    const gate = designGateOf(withRetiredValidatorsRun(buildDefaultDefinition('cr'), records));
    // The order they always ran in, whatever order the records name them.
    expect(gate.validatorsByLevel?.[3]).toEqual([
      'design_review_l3',
      'design_review_ops',
      'design_review_cost',
    ]);
  });

  it('leaves the definition alone when no record names a retired validator', () => {
    const definition = buildDefaultDefinition('cr');
    const records = [run('solution_architect'), run('design_review_l2', { cycle: 1 })];
    expect(withRetiredValidatorsRun(definition, records)).toBe(definition);
    expect(withRetiredValidatorsRun(buildDefaultDefinition('phase'), records)).toEqual(
      buildDefaultDefinition('phase'),
    );
  });

  it('adds nothing a definition frozen with the lenses already names', () => {
    const base = buildDefaultDefinition('cr');
    const frozen: WorkflowDefinitionRow = {
      ...base,
      steps: base.steps.map((step) =>
        step.id === DESIGN_GATE && step.kind === 'gate_cycle'
          ? {
              ...step,
              config: {
                ...step.config,
                validatorActivityTypes: [
                  'design_review_l1',
                  'design_review_l2',
                  'design_review_security',
                  'design_review_l3',
                ],
                validatorsByLevel: {
                  1: ['design_review_l1'],
                  2: ['design_review_l2', 'design_review_security'],
                  3: ['design_review_l3', 'design_review_security'],
                },
              },
            }
          : step,
      ),
    };
    expect(withRetiredValidatorsRun(frozen, [run('design_review_security')])).toBe(frozen);
  });
});
