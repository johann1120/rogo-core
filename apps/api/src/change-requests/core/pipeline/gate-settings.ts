// Resolve code-defined gate limits before freezing the definition. The workflow and every
// reader receive the same concrete budgets; a later settings change cannot change a running CR.
import { type FrozenSettings, frozenValue } from '../../../platform/core/domain/settings/frozen.js';
import {
  FINAL_REVIEW_MAX_CYCLES,
  REVIEW_L1_MAX_CYCLES,
  REVIEW_MAX_CYCLES,
  VERIFICATION_MAX_FAILURES,
} from '../../../platform/core/domain/settings/review-limits.js';
import type { GateCycleStepConfig, WorkflowDefinitionRow } from '../domain/workflow.js';

export function l1MaxCyclesOf(config: Pick<GateCycleStepConfig, 'l1MaxCycles'>): number {
  return config.l1MaxCycles ?? REVIEW_L1_MAX_CYCLES.default;
}

export function withGateSettings(
  definition: WorkflowDefinitionRow,
  settings: FrozenSettings | null,
): WorkflowDefinitionRow {
  return {
    ...definition,
    steps: definition.steps.map((step) => {
      if (step.kind !== 'gate_cycle') return step;
      const policy = step.config.cycleBudget;
      return {
        ...step,
        config: {
          ...step.config,
          ...(policy !== undefined && {
            maxCycles: frozenValue(
              settings,
              policy === 'final_review' ? FINAL_REVIEW_MAX_CYCLES : REVIEW_MAX_CYCLES,
            ),
          }),
          l1MaxCycles: frozenValue(settings, REVIEW_L1_MAX_CYCLES),
          maxCheckFailures: frozenValue(settings, VERIFICATION_MAX_FAILURES),
        },
      };
    }),
  };
}
