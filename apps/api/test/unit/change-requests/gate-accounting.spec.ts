import type { CrStateGate } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { validatorRoleOf } from '../../../src/change-requests/core/domain/gate-validator-role.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { freezeGateValidatorRoles } from '../../../src/change-requests/core/pipeline/freeze-gate-validator-roles.js';
import {
  configureGateBudget,
  gateBudgetView,
  gateDispatchSummary,
  rejectedGateCheck,
  reserveGateReview,
  retireGateReview,
  scheduledGateReview,
} from '../../../src/change-requests/core/state/gate-accounting.js';

function gate(extra: Partial<CrStateGate> = {}): CrStateGate {
  return {
    cycle: 1,
    at: 'validators',
    reviewRounds: 0,
    checkFailures: 0,
    roundAllowance: 5,
    checkAllowance: 5,
    baseRoundAllowance: 5,
    decisions: {},
    recordIds: [],
    accumulatedRecordIds: [],
    reviseRecordIds: [],
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
    ...extra,
  };
}

describe('canonical independent gate accounting', () => {
  it('reserves without consuming and retires a completely unscheduled review', () => {
    const reserved = reserveGateReview(gateBudgetView(gate()), 1);
    expect(reserved).toMatchObject({ reviewRounds: 0, reviewReservedCycle: 1 });
    expect(gateDispatchSummary(reserved, true).reviewRounds).toBe(1);
    expect(retireGateReview(reserved, 1)).toMatchObject({
      reviewRounds: 0,
      reviewReservedCycle: 0,
    });
  });
  it('charges a panel, parallel reviewers and same-cycle resume only once', () => {
    const started = scheduledGateReview(reserveGateReview(gateBudgetView(gate()), 1), 1);
    const atCap = { ...started, roundAllowance: 1, baseRoundAllowance: 1 };
    expect(scheduledGateReview(reserveGateReview(atCap, 1), 1)).toEqual(atCap);
    expect(started).toMatchObject({
      reviewRounds: 1,
      reviewStartedCycle: 1,
      reviewReservedCycle: 0,
    });
    expect(() => reserveGateReview({ ...atCap, cycle: 2 }, 2)).toThrow(
      'review allowance exhausted',
    );
  });
  it('requires an exact physical reservation before an actual dispatch', () => {
    expect(() => scheduledGateReview(gateBudgetView(gate()), 1)).toThrow('no reservation');
    expect(() => reserveGateReview(gateBudgetView(gate()), 2)).toThrow('another physical cycle');
  });
  it('does not let one cancelled parallel seat retire another cycle reservation', () => {
    const reserved = reserveGateReview(gateBudgetView(gate({ cycle: 2 })), 2);
    expect(retireGateReview(reserved, 1)).toEqual(reserved);
    const started = scheduledGateReview(reserved, 2);
    expect(retireGateReview(started, 2).reviewRounds).toBe(1);
  });
  it('three rejected local checks leave all five review rounds', () => {
    let budget = gateBudgetView(gate());
    for (let cycle = 1; cycle <= 3; cycle++) {
      budget = rejectedGateCheck({ ...budget, cycle }, cycle);
      expect(rejectedGateCheck(budget, cycle)).toEqual(budget);
    }
    expect(budget).toMatchObject({ checkFailures: 3, reviewRounds: 0, roundAllowance: 5 });
    for (let cycle = 4; cycle <= 8; cycle++)
      budget = scheduledGateReview(reserveGateReview({ ...budget, cycle }, cycle), cycle);
    expect(gateDispatchSummary(budget)).toEqual({
      physicalCycle: 8,
      reviewRounds: 5,
      roundAllowance: 5,
      baseRoundAllowance: 5,
      checkFailures: 3,
      checkAllowance: 5,
    });
  });
  it('preserves only grants when an L1 base escalates', () => {
    const discounted = configureGateBudget(gate(), {
      reviewBase: 2,
      configuredReviewBase: 5,
      checkBase: 5,
    });
    expect(discounted.roundAllowance).toBe(2);
    const granted = gate({ ...discounted, roundAllowance: 5 });
    const raised = configureGateBudget(granted, {
      reviewBase: 5,
      configuredReviewBase: 5,
      checkBase: 5,
    });
    expect(raised).toMatchObject({ baseRoundAllowance: 5, roundAllowance: 8 });
    expect(
      configureGateBudget(gate(raised), { reviewBase: 5, configuredReviewBase: 5, checkBase: 5 })
        .roundAllowance,
    ).toBe(8);
  });
  it('normalizes legacy configured allowance from the frozen configured base', () => {
    const old = gate({ roundAllowance: 8 });
    delete old.baseRoundAllowance;
    expect(() => gateBudgetView(old)).toThrow('frozen-base normalization');
    expect(
      configureGateBudget(old, { reviewBase: 2, configuredReviewBase: 5, checkBase: 5 }),
    ).toMatchObject({ baseRoundAllowance: 2, roundAllowance: 5 });
    expect(() =>
      configureGateBudget(
        { ...old, reviewRounds: 1 },
        { reviewBase: 2, configuredReviewBase: 5, checkBase: 5 },
      ),
    ).toThrow('explicit migration');
  });
  it('changing the review base preserves the independent check grant', () => {
    expect(
      configureGateBudget(gate({ checkAllowance: 9 }), {
        reviewBase: 2,
        configuredReviewBase: 5,
        checkBase: 5,
      }),
    ).toMatchObject({ roundAllowance: 2, checkAllowance: 9 });
  });
});

describe('frozen validator purpose', () => {
  it('uses an explicit arbitrary reviewer identity and exact remote CI check purpose', () => {
    expect(validatorRoleOf({ validatorRoles: { judge: 'reviewer' } }, 'judge')).toBe('reviewer');
    expect(validatorRoleOf({}, 'remote_ci')).toBe('other_check');
    expect(validatorRoleOf({}, 'local_verification')).toBe('local_check');
    expect(() => validatorRoleOf({}, 'looks_like_review')).toThrow('no frozen declared role');
    expect(() =>
      validatorRoleOf({ validatorRoles: { remote_ci: 'local_check' } }, 'remote_ci'),
    ).toThrow('not local_verification');
  });
  it('freezes the registry role into every default validator and refuses forged purpose', () => {
    const frozen = freezeGateValidatorRoles(buildDefaultDefinition('phase'));
    const row = frozen.steps.find((step) => step.kind === 'gate_cycle');
    if (row?.kind !== 'gate_cycle') throw new Error('missing fixture gate');
    expect(row.config.validatorRoles).toMatchObject({
      local_verification: 'local_check',
      code_review_l1: 'reviewer',
    });
    const forged = {
      ...row,
      config: { ...row.config, validatorRoles: { local_verification: 'reviewer' as const } },
    };
    expect(() => freezeGateValidatorRoles({ ...frozen, steps: [forged] })).toThrow(
      'differs from its activity declaration',
    );
    const unknown = { ...row.config, validatorActivityTypes: ['unknown'] as [string, ...string[]] };
    delete unknown.validatorsByLevel;
    delete unknown.validatorRoles;
    expect(() =>
      freezeGateValidatorRoles({ ...frozen, steps: [{ ...row, config: unknown }] }),
    ).toThrow('no declared reviewer or system-check purpose');
  });
});
