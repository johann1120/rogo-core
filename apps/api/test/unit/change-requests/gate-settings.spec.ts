import { describe, expect, it } from 'vitest';
import type {
  GateCycleStepConfig,
  WorkflowDefinitionRow,
} from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { withGateSettings } from '../../../src/change-requests/core/pipeline/gate-settings.js';
import {
  FINAL_REVIEW_MAX_CYCLES,
  REVIEW_L1_MAX_CYCLES,
  REVIEW_MAX_CYCLES,
  VERIFICATION_MAX_FAILURES,
} from '../../../src/platform/core/domain/settings/review-and-ship.js';

function gates(definition: WorkflowDefinitionRow): GateCycleStepConfig[] {
  return definition.steps.flatMap((step) => (step.kind === 'gate_cycle' ? [step.config] : []));
}

describe('frozen gate policies', () => {
  it('resolves review, final-review, L1 and check-failure budgets into each CR definition', () => {
    const definition = buildDefaultDefinition('cr');
    const frozen = {
      [REVIEW_MAX_CYCLES.key]: 8,
      [FINAL_REVIEW_MAX_CYCLES.key]: 2,
      [REVIEW_L1_MAX_CYCLES.key]: 3,
      [VERIFICATION_MAX_FAILURES.key]: 7,
    };
    const resolved = gates(withGateSettings(definition, frozen));
    expect(resolved.map((gate) => gate.maxCycles)).toEqual([8, 8, 8, 2]);
    expect(resolved.every((gate) => gate.l1MaxCycles === 3 && gate.maxCheckFailures === 7)).toBe(
      true,
    );
    const design = resolved[0];
    expect(design).toBeDefined();
    if (design === undefined) throw new Error('missing design gate');
    // A later policy resolution has no effect on the previously frozen definition.
    withGateSettings(definition, { [REVIEW_MAX_CYCLES.key]: 12 });
    expect(resolved[0]?.maxCycles).toBe(8);
    expect(gates(definition)[0]?.maxCycles).toBe(REVIEW_MAX_CYCLES.default);
  });

  it('preserves explicit budgets in custom definitions and uses registry defaults for new runs', () => {
    const definition = buildDefaultDefinition('phase');
    const step = definition.steps.find((candidate) => candidate.kind === 'gate_cycle');
    if (step?.kind !== 'gate_cycle') throw new Error('missing phase gate');
    const config = { ...step.config };
    delete config.cycleBudget;
    const custom = { ...definition, steps: [{ ...step, config: { ...config, maxCycles: 9 } }] };
    expect(gates(withGateSettings(custom, { [REVIEW_MAX_CYCLES.key]: 6 }))[0]?.maxCycles).toBe(9);
    const defaults = gates(withGateSettings(definition, null))[0];
    expect(defaults?.maxCycles).toBe(5);
    expect(defaults?.l1MaxCycles).toBe(2);
    expect(defaults?.maxCheckFailures).toBe(5);
    // The final review's own allowance (final-review-sends-fixes-to-developer 3.2).
    expect(gates(withGateSettings(buildDefaultDefinition('cr'), null)).at(-1)?.maxCycles).toBe(4);
  });
});
