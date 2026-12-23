// The final reviewer left the merge gate's table (designed-tests-decide-merge-gate-runs-check 2.3,
// 2.4). A change request whose records name it still reads those rounds as the merge gate's under
// today's table: the gate's validators, the run's position and its place in the trail. The phase's
// code review, which the developer produces too, never gains it, and a change request whose
// records never name it reads today's gate unchanged.

import { describe, expect, it } from 'vitest';
import { memberStepSuffix } from '../../../src/change-requests/core/domain/activity-panel.js';
import {
  gatePositionOf,
  validatorsOf,
} from '../../../src/change-requests/core/gate-history/gate.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { withRetiredValidatorsRun } from '../../../src/change-requests/core/pipeline/retired-validators-run.js';
import { retiredGateValidators } from '../../../src/change-requests/core/pipeline/step-tables.js';
import { isMergeGate } from '../../_helpers/final-review-gate.js';

const MERGE_GATE = 'default-cr-10';
const RAN = ['local_verification', 'cr_reviewer'];

function ran(activityType: string) {
  return { activityType, inputData: null };
}

function gateOf(kind: 'cr' | 'phase', id: string) {
  const gate = buildDefaultDefinition(kind).steps.find((step) => step.id === id);
  if (gate?.kind !== 'gate_cycle') throw new Error(`the ${kind} table has no gate ${id}`);
  return gate;
}

function codeReviewGate() {
  const gate = buildDefaultDefinition('phase').steps.find(
    (step) => step.kind === 'gate_cycle' && step.config.producerActivityType === 'developer',
  );
  if (gate?.kind !== 'gate_cycle') throw new Error('the phase table has no code review');
  return gate;
}

describe("a past final review under today's table", () => {
  it('today’s merge gate names the checks alone', () => {
    const gate = gateOf('cr', MERGE_GATE);
    expect(isMergeGate(gate)).toBe(true);
    expect(gate.config.validatorActivityTypes).toEqual(['local_verification']);
    expect(gate.config.validatorsByLevel).toBeUndefined();
  });

  it('is retired at the merge gate at every level, and at no other gate the developer produces', () => {
    for (const level of [1, 2, 3] as const) {
      expect(retiredGateValidators(gateOf('cr', MERGE_GATE).config, level)).toEqual([
        'cr_reviewer',
      ]);
      expect(retiredGateValidators(codeReviewGate().config, level)).toEqual([]);
    }
  });

  it('comes back into the merge gate, after the checks, when a record names it', () => {
    const today = buildDefaultDefinition('cr');
    const read = withRetiredValidatorsRun(today, [ran('developer'), ran('cr_reviewer')]);
    const gate = read.steps.find((step) => step.id === MERGE_GATE);
    expect(gate?.kind === 'gate_cycle' && gate.config.validatorActivityTypes).toEqual(RAN);
    expect(read.steps.filter((step) => step.id !== MERGE_GATE)).toEqual(
      today.steps.filter((step) => step.id !== MERGE_GATE),
    );
  });

  it('leaves the phase table as it is, whatever the records name', () => {
    const today = buildDefaultDefinition('phase');
    expect(withRetiredValidatorsRun(today, [ran('developer'), ran('cr_reviewer')])).toBe(today);
  });

  it('reads today’s gate unchanged when no record names it', () => {
    const today = buildDefaultDefinition('cr');
    expect(withRetiredValidatorsRun(today, [ran('developer'), ran('local_verification')])).toBe(
      today,
    );
    expect(withRetiredValidatorsRun(today, [])).toBe(today);
  });

  it('keeps its position, its round and its place in the trail', () => {
    expect(validatorsOf(gateOf('cr', MERGE_GATE).config)).toEqual(RAN);
    const position = gatePositionOf(`${MERGE_GATE}--cr_reviewer/cycle-2`, 'cr_reviewer');
    expect(position).toMatchObject({
      role: 'reviewer',
      activityType: 'cr_reviewer',
      cycle: 2,
      gateStepId: MERGE_GATE,
      stepIndex: 10,
      producer: 'developer',
      validators: RAN,
      maxCycles: 4,
    });
    expect(
      gatePositionOf(`${MERGE_GATE}--cr_reviewer${memberStepSuffix('m1')}/cycle-2`, 'cr_reviewer'),
    ).toEqual(position);
  });

  it('is no reviewer of the phase’s code review', () => {
    const gate = codeReviewGate();
    expect(validatorsOf(gate.config)).not.toContain('cr_reviewer');
    expect(gatePositionOf(`phase-1--${gate.id}--cr_reviewer/cycle-1`, 'cr_reviewer')).toBeNull();
  });
});
