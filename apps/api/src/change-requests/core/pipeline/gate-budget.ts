import type { CrGateBudgetSummary, CrProgressGate, CrProgressState } from '@rogo/api-schemas';

export interface GateBudget extends Omit<CrGateBudgetSummary, 'baseRoundAllowance'> {
  stepId: string;
  stepKey: string;
  baseRoundAllowance: number | null;
  exhaustedBudget: 'review' | 'checks' | null;
  exhaustedResumeAt: 'validators' | 'revise' | null;
  // Compatibility alias; physical attempts are never bounded by this allowance.
  maxCycles: number;
}

function summary(gate: CrProgressGate) {
  return {
    physicalCycle: gate.cycle,
    reviewRounds: gate.reviewRounds,
    roundAllowance: gate.roundAllowance,
    baseRoundAllowance: gate.baseRoundAllowance ?? null,
    checkFailures: gate.checkFailures,
    checkAllowance: gate.checkAllowance,
    exhaustedBudget: gate.exhaustedBudget ?? null,
    exhaustedResumeAt: gate.exhaustedResumeAt ?? null,
  };
}

// Actual workflow allowances include grants and in-gate escalation. A phase gate keeps its
// canonical phase identity; records and assurance payloads cannot recompute its current budget.
export function gateBudgets(state: CrProgressState): GateBudget[] {
  return Object.entries(state.gates).map(([stepKey, gate]) => ({
    stepId: stepKey.slice(stepKey.indexOf('/') + 1),
    stepKey,
    ...summary(gate),
    maxCycles: gate.roundAllowance,
  }));
}
