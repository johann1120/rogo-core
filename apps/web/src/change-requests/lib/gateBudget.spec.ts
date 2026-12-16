import { describe, expect, it } from 'vitest';
import {
  definition,
  gateBudget,
  gateStep,
  record,
  snapshot,
} from '@/shared/lib/__fixtures__/snapshot';
import { deriveGateCycle, gatesWithCycles } from '../components/cr-detail/gateCycleModel';
import { gateBudgetForRecord, gateBudgetLabel } from './gateBudget';

const step = gateStep();
const key = `cr/${step.id}`;
const captured = {
  physicalCycle: 1,
  reviewRounds: 1,
  roundAllowance: 2,
  baseRoundAllowance: 2,
  checkFailures: 0,
  checkAllowance: 5,
};

function fixture(cycle: number) {
  const attempt = record({ activityType: 'design_review', inputData: { parameters: { cycle } } });
  const snap = snapshot({ workflowDefinition: definition([step]), crActivityRecords: [attempt] });
  const gate = new Map(Object.entries(snap.projection.state.gates)).get(key);
  if (gate === undefined) throw new Error('missing declared gate');
  return { snap, gate, attempt };
}

describe('gate budget evidence', () => {
  it('shows physical attempts separately from actual review and check budgets', () => {
    const { snap, gate, attempt } = fixture(8);
    Object.assign(gate, {
      reviewRounds: 1,
      checkFailures: 3,
      roundAllowance: 5,
      baseRoundAllowance: 5,
      checkAllowance: 5,
    });
    // A contradictory derived view cannot replace canonical counts.
    snap.gateBudgets = [gateBudget({ stepKey: key, maxCycles: 99 })];
    const budget = gateBudgetForRecord(snap, step, null, 8, attempt);
    expect(gateBudgetLabel(8, budget)).toBe('attempt 8 · reviews 1/5 · local check failures 3/5');
    expect(gateBudgetLabel(8, budget)).not.toContain('8 of 5');
  });

  it.each([
    ['open', 'validators', 'in_progress'],
    ['open', 'revise', 'revise'],
    ['exhausted', 'exhausted', 'exhausted'],
  ] as const)('uses canonical %s/%s at physical attempt eight', (outcome, at, decision) => {
    const { snap, gate } = fixture(8);
    Object.assign(gate, { reviewRounds: 1, checkFailures: 3, roundAllowance: 5, outcome, at });
    const owner = gatesWithCycles(snap)[0];
    if (owner === undefined) throw new Error('missing gate owner');
    expect(deriveGateCycle(snap, owner, 8)?.decision.decision).toBe(decision);
  });

  it('shows zero spent reviews while local checks have failed', () => {
    const { snap, gate, attempt } = fixture(3);
    Object.assign(gate, {
      reviewRounds: 0,
      checkFailures: 3,
      roundAllowance: 5,
      checkAllowance: 5,
    });
    expect(gateBudgetForRecord(snap, step, null, 3, attempt)).toMatchObject({
      reviewRounds: 0,
      checkFailures: 3,
    });
  });

  it('keeps a historical captured allowance after later grants', () => {
    const { snap, gate } = fixture(2);
    gate.roundAllowance = 8;
    const historical = record({ inputData: { parameters: { cycle: 1, gateBudget: captured } } });
    expect(gateBudgetForRecord(snap, step, null, 1, historical)).toEqual(captured);
  });

  it('leaves an unrecorded historical budget unknown', () => {
    const { snap } = fixture(2);
    expect(gateBudgetForRecord(snap, step, null, 1, record())).toBeNull();
    expect(gateBudgetLabel(1, null)).toBe('attempt 1');
  });

  it.each([
    { ...captured, physicalCycle: 2 },
    { ...captured, reviewRounds: -1 },
    { ...captured, checkAllowance: '5' },
  ])('refuses mismatched or malformed captured budget %j', (budget) => {
    const { snap } = fixture(3);
    const historical = record({ inputData: { parameters: { gateBudget: budget } } });
    expect(gateBudgetForRecord(snap, step, null, 1, historical)).toBeNull();
  });
});
