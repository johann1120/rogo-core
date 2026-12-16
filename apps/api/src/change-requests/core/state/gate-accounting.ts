import type { CrGateBudgetSummary, CrProgressGate } from '@rogo/api-schemas';

export type GateBudget = 'review' | 'checks';
export type GateResumeAt = 'validators' | 'revise';
export interface GateBudgetView {
  cycle: number;
  reviewRounds: number;
  checkFailures: number;
  roundAllowance: number;
  baseRoundAllowance: number;
  checkAllowance: number;
  reviewReservedCycle: number;
  reviewStartedCycle: number;
  checkFailedCycle: number;
  exhaustedBudget: GateBudget | null;
  exhaustedResumeAt: GateResumeAt | null;
}

export class GateBudgetExhausted extends Error {
  constructor(readonly budget: GateBudget) {
    super(`${budget} allowance exhausted`);
    this.name = 'GateBudgetExhausted';
  }
}

export function gateBudgetView(gate: CrProgressGate): GateBudgetView {
  if (gate.baseRoundAllowance === undefined)
    throw new Error('gate accounting requires frozen-base normalization');
  return {
    cycle: gate.cycle,
    reviewRounds: gate.reviewRounds,
    checkFailures: gate.checkFailures,
    roundAllowance: gate.roundAllowance,
    baseRoundAllowance: gate.baseRoundAllowance,
    checkAllowance: gate.checkAllowance,
    reviewReservedCycle: gate.reviewReservedCycle ?? 0,
    reviewStartedCycle: gate.reviewStartedCycle ?? 0,
    checkFailedCycle: gate.checkFailedCycle ?? 0,
    exhaustedBudget: gate.exhaustedBudget ?? null,
    exhaustedResumeAt: gate.exhaustedResumeAt ?? null,
  };
}

export function configureGateBudget(
  gate: CrProgressGate,
  config: { reviewBase: number; configuredReviewBase: number; checkBase: number },
): GateBudgetView {
  if (
    gate.baseRoundAllowance === undefined &&
    gate.reviewRounds > 0 &&
    gate.reviewStartedCycle === undefined
  )
    throw new Error('gate accounting requires an explicit migration of consumed review rounds');
  const priorBase = gate.baseRoundAllowance ?? config.configuredReviewBase;
  const grants = gate.roundAllowance - priorBase;
  if (grants < 0) throw new Error('gate review allowance is below its recorded base');
  if (!Number.isSafeInteger(config.reviewBase + grants))
    throw new Error('gate review allowance exceeds the safe integer bound');
  return {
    ...gateBudgetView({ ...gate, baseRoundAllowance: priorBase }),
    baseRoundAllowance: config.reviewBase,
    roundAllowance: config.reviewBase + grants,
    checkAllowance: Math.max(gate.checkAllowance, config.checkBase),
  };
}

function sameCycle(gate: GateBudgetView, cycle: number): void {
  if (!Number.isSafeInteger(cycle) || cycle < 1 || cycle !== gate.cycle)
    throw new Error('gate accounting names another physical cycle');
}

export function reserveGateReview(gate: GateBudgetView, cycle: number): GateBudgetView {
  sameCycle(gate, cycle);
  if (gate.reviewStartedCycle === cycle || gate.reviewReservedCycle === cycle) return gate;
  if (gate.reviewRounds >= gate.roundAllowance) throw new GateBudgetExhausted('review');
  return { ...gate, reviewReservedCycle: cycle };
}

export function scheduledGateReview(gate: GateBudgetView, cycle: number): GateBudgetView {
  sameCycle(gate, cycle);
  if (gate.reviewStartedCycle === cycle) return gate;
  if (gate.reviewReservedCycle !== cycle) throw new Error('review dispatch has no reservation');
  if (gate.reviewRounds >= gate.roundAllowance) throw new GateBudgetExhausted('review');
  return {
    ...gate,
    reviewRounds: gate.reviewRounds + 1,
    reviewStartedCycle: cycle,
    reviewReservedCycle: 0,
  };
}

export function retireGateReview(gate: GateBudgetView, cycle: number): GateBudgetView {
  return gate.reviewReservedCycle === cycle ? { ...gate, reviewReservedCycle: 0 } : gate;
}

export function rejectedGateCheck(gate: GateBudgetView, cycle: number): GateBudgetView {
  sameCycle(gate, cycle);
  if (gate.checkFailedCycle === cycle) return gate;
  if (!Number.isSafeInteger(gate.checkFailures + 1))
    throw new Error('gate check count exceeds the safe integer bound');
  return { ...gate, checkFailures: gate.checkFailures + 1, checkFailedCycle: cycle };
}

export function gateDispatchSummary(gate: GateBudgetView, reviewer = false): CrGateBudgetSummary {
  const reviewRounds =
    reviewer && gate.reviewStartedCycle !== gate.cycle ? gate.reviewRounds + 1 : gate.reviewRounds;
  return {
    physicalCycle: gate.cycle,
    reviewRounds,
    roundAllowance: gate.roundAllowance,
    baseRoundAllowance: gate.baseRoundAllowance,
    checkFailures: gate.checkFailures,
    checkAllowance: gate.checkAllowance,
  };
}
