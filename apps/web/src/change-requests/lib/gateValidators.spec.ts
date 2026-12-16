// Which reviewers a gate actually wanted — the answer the step rail and the
// gate summary share.
//
// CR-8's PHASE gate: the code review resolved to L3 and ran exactly
// `code_review_l3` + `local_verification`. A phase gate names no `levelSource`
// (it cannot point at a step index in the CR workflow — `step-tables.ts`) and
// publishes no level in any record's `outputData`, so the level read came back
// null, the list widened to the flat union, and the rail showed L1 and L2 as
// reviewers with "no result" that were never asked to run.

import { describe, expect, it } from 'vitest';
import { gateStep, record } from '../../shared/lib/__fixtures__/snapshot';
import {
  gateLevelFor,
  gateValidatorsFor,
  LENS_NOT_NEEDED,
  leftOutOfRound,
  lensSkipReason,
  SKIPPED_BEHIND_CHECK,
  skippedBehindCheck,
} from './gateValidators';
import type { ActivityRecordRow, GateCycleStepConfig, WorkflowStepRow } from './snapshotTypes';

// The phase gate, as `step-tables.ts` declares it: every level's reviewers in
// the union, per-level lists, and NO levelSource.
function phaseGate(): WorkflowStepRow {
  const config = {
    producerActivityType: 'developer',
    validatorActivityTypes: [
      'code_review_l1',
      'code_review_l2',
      'code_review_l3',
      'local_verification',
    ],
    validatorsByLevel: {
      '1': ['code_review_l1', 'local_verification'],
      '2': ['code_review_l2', 'local_verification'],
      '3': ['code_review_l3', 'local_verification'],
    },
    maxCycles: 3,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
  } as unknown as GateCycleStepConfig;
  return gateStep({ config });
}

// The executor persists the told level next to the cycle, in
// `inputData.parameters` — the exact value the run saw.
function told(activityType: string, assuranceLevel: number): ActivityRecordRow {
  return record({ activityType, inputData: { parameters: { assuranceLevel, cycle: 1 } } });
}

describe('gateValidatorsFor', () => {
  it('reads the level its own runs were TOLD, when no record publishes one', () => {
    const records = [told('local_verification', 3), told('code_review_l3', 3)];
    expect(gateValidatorsFor(phaseGate(), records)).toEqual([
      'code_review_l3',
      'local_verification',
    ]);
  });

  it('does not list a level’s reviewers that were never asked to run', () => {
    const validators = gateValidatorsFor(phaseGate(), [told('code_review_l3', 3)]);
    expect(validators).not.toContain('code_review_l1');
    expect(validators).not.toContain('code_review_l2');
  });

  it('follows the told level down as well as up', () => {
    expect(gateValidatorsFor(phaseGate(), [told('code_review_l1', 1)])).toEqual([
      'code_review_l1',
      'local_verification',
    ]);
  });

  // A told level on some OTHER gate's step is not this gate's answer: a CR
  // scope holds the design gate's records and the plan gate's, and both carry
  // told levels.
  it('ignores a told level from an activity this gate does not own', () => {
    const strays = [told('design_review_l1', 1), told('plan_review_l2', 2)];
    expect(gateValidatorsFor(phaseGate(), strays)).toHaveLength(4);
  });

  // Unchanged: with nothing told and nothing published, an over-wide list is a
  // worse summary than a right-sized one but still better than a short one.
  it('falls back to the union when no level is known at all', () => {
    expect(gateValidatorsFor(phaseGate(), [record({ activityType: 'developer' })])).toHaveLength(4);
  });
});

describe('gateLevelFor', () => {
  it('answers for a gate with no levelSource, from what its runs were told', () => {
    expect(gateLevelFor(phaseGate(), [], [told('code_review_l3', 3)])).toBe(3);
  });

  // The workflow takes the max over every hoisted level, so a design review can run at L3 behind
  // a triage that published 2: the level the gate's runs were told is the one it ran at.
  it('prefers the level its runs were told over a lower one its source published', () => {
    const triage = {
      id: 'triage',
      kind: 'activity',
      stepIndex: 1,
      activityType: 'design_triage',
      config: {},
      nextStepIndex: null,
    } as unknown as WorkflowStepRow;
    const designGate = gateStep({
      stepIndex: 3,
      config: {
        producerActivityType: 'solution_architect',
        validatorActivityTypes: ['design_review_l1', 'design_review_l2', 'design_review_l3'],
        validatorsByLevel: {
          '1': ['design_review_l1'],
          '2': ['design_review_l2'],
          '3': ['design_review_l3'],
        },
        levelSource: 1,
        maxCycles: 3,
        approvalPolicy: 'all',
        onBlock: 'notify_human',
      } as unknown as GateCycleStepConfig,
    });
    const records = [
      record({ activityType: 'design_triage', outputData: { assuranceLevel: 2 } }),
      told('design_review_l3', 3),
    ];
    expect(gateLevelFor(designGate, [triage, designGate], records)).toBe(3);
    // With no run told a level yet, the source's level stands.
    expect(gateLevelFor(designGate, [triage, designGate], records.slice(0, 1))).toBe(2);
  });

  it('is null when nothing names a level — never a guessed 1', () => {
    expect(gateLevelFor(phaseGate(), [], [record({ activityType: 'developer' })])).toBeNull();
  });
});

// pipeline-efficiency #10 — the phase gate runs `local_verification` first and
// its reviewer only on a pass (`verify-before-review`). A round whose check
// failed has no review in it, and none was owed.
const VALIDATORS = ['code_review_l1', 'local_verification'];
const check = (cycle: number, decision: 'approved' | 'rejected', status = 'success') =>
  record({
    id: `lv-${String(cycle)}`,
    activityType: 'local_verification',
    status,
    inputData: { parameters: { cycle } },
    outputData: { shape: 'system_result', decision },
  });
const review = (cycle: number) =>
  record({
    id: `cr-${String(cycle)}`,
    activityType: 'code_review_l1',
    inputData: { parameters: { cycle } },
    outputData: { decision: 'approved' },
  });

describe('skippedBehindCheck', () => {
  it('a reviewer with no record in a round whose check failed was never asked', () => {
    expect(skippedBehindCheck(VALIDATORS, 'code_review_l1', 1, [check(1, 'rejected')])).toBe(true);
  });

  it('not when the check passed, is still running, or the reviewer did run', () => {
    expect(skippedBehindCheck(VALIDATORS, 'code_review_l1', 1, [check(1, 'approved')])).toBe(false);
    const running = record({
      activityType: 'local_verification',
      status: 'in_progress',
      inputData: { parameters: { cycle: 1 } },
    });
    expect(skippedBehindCheck(VALIDATORS, 'code_review_l1', 1, [running])).toBe(false);
    expect(
      skippedBehindCheck(VALIDATORS, 'code_review_l1', 1, [check(1, 'rejected'), review(1)]),
    ).toBe(false);
  });

  it('reads only the round asked about', () => {
    const records: ActivityRecordRow[] = [check(1, 'approved'), review(1), check(2, 'rejected')];
    expect(skippedBehindCheck(VALIDATORS, 'code_review_l1', 2, records)).toBe(true);
    expect(skippedBehindCheck(VALIDATORS, 'code_review_l1', 1, records)).toBe(false);
    expect(skippedBehindCheck(VALIDATORS, 'code_review_l1', null, records)).toBe(false);
  });

  it('a reviewer rejection is not a failed check', () => {
    const rejected = record({
      activityType: 'design_review_security',
      inputData: { parameters: { cycle: 1 } },
      outputData: { decision: 'rejected' },
    });
    expect(
      skippedBehindCheck(['design_review_l3', 'design_review_security'], 'design_review_l3', 1, [
        rejected,
      ]),
    ).toBe(false);
  });
});

// The design gate at L2 under `lenses-by-change`: the level reviewer ran, the
// cost lens was not needed, and every call the round made says so.
const DESIGN_L2 = [
  'design_review_l2',
  'design_review_security',
  'design_review_ops',
  'design_review_cost',
];
const COST_REASON = 'nothing metered or growing: no capacity analysis';
const narrowed = (activityType: string, cycle: number) =>
  record({
    id: `${activityType}-${String(cycle)}`,
    activityType,
    inputData: {
      parameters: {
        assuranceLevel: 2,
        cycle,
        skippedLenses: [{ activityType: 'design_review_cost', reason: COST_REASON }],
      },
    },
    outputData: { decision: 'approved' },
  });

describe('lensSkipReason', () => {
  it('reads why a lens has no record off the round that left it out', () => {
    const round = [narrowed('design_review_l2', 1), narrowed('design_review_security', 1)];
    expect(lensSkipReason(DESIGN_L2, 'design_review_cost', 1, round)).toBe(COST_REASON);
  });

  it('null for a lens the round asked, another round, or no round at all', () => {
    const round = [narrowed('design_review_l2', 1)];
    expect(lensSkipReason(DESIGN_L2, 'design_review_security', 1, round)).toBeNull();
    expect(lensSkipReason(DESIGN_L2, 'design_review_cost', 2, round)).toBeNull();
    expect(lensSkipReason(DESIGN_L2, 'design_review_cost', null, round)).toBeNull();
    const ranAnyway = [
      ...round,
      record({ activityType: 'design_review_cost', inputData: { parameters: { cycle: 1 } } }),
    ];
    expect(lensSkipReason(DESIGN_L2, 'design_review_cost', 1, ranAnyway)).toBeNull();
  });

  it('a record from before the marker carries no skip list: nothing to read', () => {
    const old = record({
      activityType: 'design_review_l2',
      inputData: { parameters: { assuranceLevel: 2, cycle: 1 } },
    });
    expect(lensSkipReason(DESIGN_L2, 'design_review_cost', 1, [old])).toBeNull();
  });
});

describe('leftOutOfRound', () => {
  it('says why the gate left a validator out, or null when it was owed', () => {
    expect(
      leftOutOfRound(DESIGN_L2, 'design_review_cost', 1, [narrowed('design_review_l2', 1)]),
    ).toBe(`${LENS_NOT_NEEDED} — ${COST_REASON}`);
    expect(leftOutOfRound(VALIDATORS, 'code_review_l1', 1, [check(1, 'rejected')])).toBe(
      SKIPPED_BEHIND_CHECK,
    );
    expect(
      leftOutOfRound(DESIGN_L2, 'design_review_ops', 1, [narrowed('design_review_l2', 1)]),
    ).toBeNull();
  });
});
