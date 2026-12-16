// The run audit's one reviewer test (plan-review-on-the-shared-doer-reviewer-base 2.7, inventory
// §7.5): the side the record's identity carries, from the declaration — what `review.ready_check`'s
// role and `gates.rounds`' rounds both read.

import { describe, expect, it } from 'vitest';

import { isReviewerRecord } from '../../../src/run-insights/core/run-audit/checks/reads.js';
import { attemptOf } from '../../fixtures/run-records/views.js';

function of(outputData: Record<string, unknown>) {
  return attemptOf({ activityType: 'any', outputData });
}

describe('isReviewerRecord', () => {
  it('reads a delivery-layout record by its stored identity side', () => {
    expect(isReviewerRecord(of({ identity: { side: 'reviewer' }, payload: {} }))).toBe(true);
    expect(
      isReviewerRecord(
        of({ identity: { side: 'doer' }, contractId: 'design_review@1', payload: {} }),
      ),
    ).toBe(false);
  });

  it('reads a legacy record by the side its registered contract declares', () => {
    expect(isReviewerRecord(of({ contractId: 'design_review@1', decision: 'approved' }))).toBe(
      true,
    );
    expect(isReviewerRecord(of({ contractId: 'code_review@1', payload: {} }))).toBe(true);
    // A doer's record is a doer's, attestation rows or not.
    expect(isReviewerRecord(of({ contractId: 'solution_design@1', upstreamConformance: [] }))).toBe(
      false,
    );
  });

  it('reads a record of no registered contract as a reviewer only by its stamped attestations', () => {
    expect(isReviewerRecord(of({ upstreamConformance: [] }))).toBe(true);
    // A validator's verdict is no level reviewer's, though a legacy read would infer one.
    expect(
      isReviewerRecord(of({ shape: 'system_result', decision: 'rejected', comments: 'red' })),
    ).toBe(false);
    expect(isReviewerRecord(of({ shape: 'human_verdict', outcome: 'approved' }))).toBe(false);
  });
});
