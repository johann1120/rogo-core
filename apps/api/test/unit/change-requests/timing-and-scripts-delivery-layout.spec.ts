// `cr:timing`'s record reads (the plan's phases, a review's disputes, a run's repo checks) and the
// repeat bench's review reading (`scripts/repeat-record.ts`) read a level record's parts through the
// contract reader (plan-review-on-the-shared-doer-reviewer-base 2.6): a record written before the
// delivery layout and the same record in it read alike.

import { deliveryLayoutOf } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { reviewReadingOf } from '../../../scripts/repeat-record.js';
import { stepDisputesOf } from '../../../src/change-requests/core/timing/disputes.js';
import { stepRepoChecksOf } from '../../../src/change-requests/core/timing/repo-checks.js';
import { planShapeOf } from '../../../src/change-requests/core/timing/timing-report.js';

type Json = Record<string, unknown>;

const PHASES = [
  { id: 'P1', files: [{ path: 'a.ts' }, { path: 'a.ts' }, { path: 'b.ts' }] },
  { id: 'P2', files: [] },
];

// A planner's record as the flat layout stored it.
const legacyPlanner: Json = {
  shape: 'structured',
  summary: 'plan',
  contractId: 'release_plan@1',
  payload: { phases: PHASES },
  documents: [],
  phases: [
    { name: 'P1', description: 'one' },
    { name: 'P2', description: 'two' },
  ],
};

const VALIDATION_RECORD = {
  repoChecks: [
    { judgeRound: 1, seconds: 12.5, skipped: false, outcome: 'passed' },
    { judgeRound: 2, seconds: 0.1, skipped: true, outcome: 'passed' },
  ],
  judge: { rounds: [{ calls: 2 }, { calls: 0 }] },
};

// A plan review's record as the flat layout stored it: the attestations, the verdict copy, the
// validation record beside the payload.
const legacyReview: Json = {
  shape: 'structured',
  summary: 'review',
  contractId: 'plan_review@1',
  payload: { verdict: 'revise' },
  documents: [],
  upstreamConformance: [
    {
      activityType: 'release_planner',
      documentId: 'std',
      obligationId: 'std#1',
      assessment: 'confirmed',
    },
    {
      activityType: 'release_planner',
      documentId: 'std',
      obligationId: 'std#2',
      assessment: 'disputed',
    },
  ],
  decision: 'rejected',
  comments: 'Fix std#2.',
  structuredVerdict: { verdict: 'revise' },
  validationRecord: VALIDATION_RECORD,
};

function inDeliveryLayout(output: Json, side: 'doer' | 'reviewer'): Json {
  return deliveryLayoutOf(output, { side }).layout;
}

const record = (outputData: Json) => ({
  activityType: 'release_planner',
  inputData: { stepKey: 'default-cr-6--release_planner/cycle-2' },
  outputData,
});

describe('cr:timing reads a level record in either layout', () => {
  const planner = inDeliveryLayout(legacyPlanner, 'doer');
  const review = inDeliveryLayout(legacyReview, 'reviewer');

  it('moves the parts it reads out of the flat layout', () => {
    expect(review).toMatchObject({
      identity: { side: 'reviewer' },
      attestations: { upstreamConformance: legacyReview['upstreamConformance'] },
      run: { validationRecord: VALIDATION_RECORD },
    });
    expect(review).not.toHaveProperty('upstreamConformance');
    expect(review).not.toHaveProperty('validationRecord');
  });

  it("the plan's phases: the payload's, or a running draft's submission", () => {
    const expected = {
      cycle: 2,
      seeded: false,
      phases: [
        { id: 'P1', files: 2 },
        { id: 'P2', files: 0 },
      ],
    };
    expect(planShapeOf([record(legacyPlanner)])).toEqual(expected);
    expect(planShapeOf([record(planner)])).toEqual(expected);
    const draft = { shape: 'structured_draft', submitted: { phases: PHASES } };
    expect(planShapeOf([record(draft)])).toEqual(expected);
  });

  it("a review's disputes: the stamped attestations, never the payload's", () => {
    const expected = { attested: 2, disputed: ['std#2'], offListRefusals: 0 };
    expect(stepDisputesOf(legacyReview, [])).toEqual(expected);
    expect(stepDisputesOf(review, [])).toEqual(expected);
    // Rows only the payload carries are no stamped attestation: nothing attested.
    const unstamped = {
      ...legacyReview,
      upstreamConformance: undefined,
      payload: { upstreamConformance: legacyReview['upstreamConformance'] },
    };
    expect(stepDisputesOf(unstamped, [])).toBeNull();
    expect(stepDisputesOf(inDeliveryLayout(unstamped, 'reviewer'), [])).toBeNull();
    expect(stepDisputesOf(planner, [])).toBeNull();
  });

  it("a run's repo checks: its validation record", () => {
    const expected = { runs: VALIDATION_RECORD.repoChecks, judgeRounds: 1 };
    expect(stepRepoChecksOf(legacyReview)).toEqual(expected);
    expect(stepRepoChecksOf(review)).toEqual(expected);
    expect(stepRepoChecksOf(planner)).toBeNull();
  });
});

describe("the repeat bench's review reading in either layout", () => {
  it('the verdict, the decision and each obligation, the same off both', () => {
    const expected = {
      verdict: 'revise',
      decision: 'rejected',
      obligations: new Map([
        ['std#1', 'confirmed'],
        ['std#2', 'disputed'],
      ]),
    };
    expect(reviewReadingOf(legacyReview)).toEqual(expected);
    expect(reviewReadingOf(inDeliveryLayout(legacyReview, 'reviewer'))).toEqual(expected);
  });

  it('a legacy verdict copy answers where the payload names no verdict; payload rows where none are stamped', () => {
    const legacy = {
      ...legacyReview,
      payload: { upstreamConformance: [legacyReview['upstreamConformance']].flat().slice(0, 1) },
      upstreamConformance: undefined,
    };
    expect(reviewReadingOf(legacy)).toEqual({
      verdict: 'revise',
      decision: 'rejected',
      obligations: new Map([['std#1', 'confirmed']]),
    });
  });
});
