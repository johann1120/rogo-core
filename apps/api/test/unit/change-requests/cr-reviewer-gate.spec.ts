// The reject-doesn't-merge guard. The merge gate MUST be a gate_cycle, not a plain activity: a
// plain activity's decision is never inspected, so a failed check would advance and the change
// request would merge anyway (no compile error catches it; this test does). Since
// designed-tests-decide-merge-gate-runs-check 2.3 the gate runs the checks alone; a change request
// frozen before that keeps the final reviewer after them, in the same gate.

import { describe, expect, it } from 'vitest';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { finalReviewCrDefinition, isMergeGate } from '../../_helpers/final-review-gate.js';

describe('the merge gate is wired as a gate (reject-does-not-merge guard)', () => {
  it('the seeded CR definition gives the checks a four-round gate the developer fixes for', () => {
    const def = buildDefaultDefinition('cr');
    const step = def.steps.find((s) => isMergeGate(s));
    expect(step).toBeDefined();
    if (step?.kind !== 'gate_cycle') throw new Error('the merge gate is not a gate_cycle');
    expect(step.config.maxCycles).toBe(4);
    expect(step.config.producerActivityType).toBe('developer');
    expect(step.config.retryProducer).toBeUndefined();
    expect(step.config.validatorActivityTypes).toEqual(['local_verification']);
    expect(step.config.onExhausted).toBe('block');
    const closer = def.steps.find((s) => s.kind === 'activity' && s.activityType === 'cr_closer');
    expect(closer).toBeDefined();
    expect((closer?.stepIndex ?? 0) > step.stepIndex).toBe(true);
  });

  it('a definition frozen with the final review keeps it in that gate, after the checks', () => {
    const step = finalReviewCrDefinition().steps.find((s) => isMergeGate(s));
    if (step?.kind !== 'gate_cycle') throw new Error('the merge gate is not a gate_cycle');
    expect(step.config.validatorActivityTypes).toEqual(['local_verification', 'cr_reviewer']);
    expect(step.config.producerActivityType).toBe('developer');
    expect(step.config.maxCycles).toBe(4);
  });

  it('no check or reviewer of the merge gate is a plain activity step', () => {
    for (const def of [buildDefaultDefinition('cr'), finalReviewCrDefinition()]) {
      const plain = def.steps.filter(
        (s) =>
          s.kind === 'activity' && ['cr_reviewer', 'local_verification'].includes(s.activityType),
      );
      expect(plain).toEqual([]);
    }
  });
});
