// Phase 9 (Finding 1 / P9-D20) — the reject-doesn't-merge guard. The CR
// `cr_reviewer` step MUST be a gate_cycle, not a plain activity.
// If a Phase-8 rebase silently reverts it to `activity`, the interpreter never
// inspects outputData.decision for it, a rejecting reviewer returns
// {kind:'advance'}, and the CR merges anyway — the exact bug this gate exists
// to prevent (no compile error catches it; this test does).

import { describe, expect, it } from 'vitest';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';

describe('CR cr_reviewer is wired as a gate (reject-does-not-merge guard)', () => {
  // final-review-sends-fixes-to-developer 3.1: a reject goes to the developer as a fix, the
  // checks run on it, and the reviewer reads it again — four rounds, then a person.
  it('the seeded CR definition gives cr_reviewer a four-round gate the developer fixes for', () => {
    const def = buildDefaultDefinition('cr');
    const step = def.steps.find(
      (s) => s.kind === 'gate_cycle' && s.config.validatorActivityTypes.includes('cr_reviewer'),
    );
    expect(step).toBeDefined();
    if (step?.kind !== 'gate_cycle') throw new Error('cr_reviewer is not a gate_cycle');
    expect(step.config.maxCycles).toBe(4);
    expect(step.config.producerActivityType).toBe('developer');
    expect(step.config.retryProducer).toBeUndefined();
    expect(step.config.validatorActivityTypes).toEqual(['local_verification', 'cr_reviewer']);
    expect(step.config.onExhausted).toBe('block');
    // cr_closer follows the gate, so approve → success → merge; reject →
    // max-cycles → blocked (no merge).
    const closer = def.steps.find((s) => s.kind === 'activity' && s.activityType === 'cr_closer');
    expect(closer).toBeDefined();
    expect((closer?.stepIndex ?? 0) > step.stepIndex).toBe(true);
  });

  it('cr_reviewer is NOT a plain activity step (the bug Phase 9 prevents)', () => {
    const def = buildDefaultDefinition('cr');
    const plain = def.steps.find((s) => s.kind === 'activity' && s.activityType === 'cr_reviewer');
    expect(plain).toBeUndefined();
  });
});
