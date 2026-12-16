import { type CrGateBudgetSummary, crGateBudgetSummarySchema } from '@rogo/api-schemas';
import { gateState, stepKey } from './projectedState';
import type { ActivityRecordRow, CrSnapshot, WorkflowStepRow } from './snapshotTypes';

export type GateDisplayBudget = Omit<CrGateBudgetSummary, 'baseRoundAllowance'> & {
  readonly baseRoundAllowance: number | null;
};

export function gateBudgetForRecord(
  snapshot: CrSnapshot,
  step: WorkflowStepRow,
  phaseId: string | null,
  cycle: number,
  record: ActivityRecordRow | null,
): GateDisplayBudget | null {
  const gate = gateState(snapshot.projection.state, stepKey(step, phaseId));
  if (gate?.cycle === cycle)
    return {
      physicalCycle: gate.cycle,
      reviewRounds: gate.reviewRounds,
      roundAllowance: gate.roundAllowance,
      baseRoundAllowance: gate.baseRoundAllowance ?? null,
      checkFailures: gate.checkFailures,
      checkAllowance: gate.checkAllowance,
    };
  const parameters = record?.inputData?.['parameters'];
  if (typeof parameters !== 'object' || parameters === null || Array.isArray(parameters))
    return null;
  const parsed = crGateBudgetSummarySchema.safeParse(
    Object.getOwnPropertyDescriptor(parameters, 'gateBudget')?.value,
  );
  return parsed.success && parsed.data.physicalCycle === cycle ? parsed.data : null;
}

export function gateBudgetLabel(cycle: number, budget: GateDisplayBudget | null): string {
  const counts =
    budget === null
      ? ''
      : ` · reviews ${String(budget.reviewRounds)}/${String(budget.roundAllowance)}` +
        ` · local check failures ${String(budget.checkFailures)}/${String(budget.checkAllowance)}`;
  return `attempt ${String(cycle)}${counts}`;
}
