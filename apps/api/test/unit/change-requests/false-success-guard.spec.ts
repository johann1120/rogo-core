// G3 — the reviewer false-success guard. Pure assessment: a reviewer approving
// while the deterministic verifier rejects is the suspected false-success.

import { describe, expect, it } from 'vitest';

import {
  assessFalseSuccess,
  classifyValidator,
  evidenceCountOf,
} from '../../../src/change-requests/core/domain/false-success-guard.js';

describe('false-success guard (G3)', () => {
  it('classifies validators by name', () => {
    expect(classifyValidator('code_review_l1')).toBe('reviewer');
    expect(classifyValidator('local_verification')).toBe('verifier');
    expect(classifyValidator('phase_committer')).toBe('other');
  });

  it('counts structured evidence from a review output', () => {
    expect(evidenceCountOf({ evidence: [{ file: 'a.ts', claim: 'ok' }] })).toBe(1);
    expect(evidenceCountOf({ decision: 'approved' })).toBe(0);
    expect(evidenceCountOf(null)).toBe(0);
  });

  it('suspects a false-success when a reviewer approves but the verifier rejects', () => {
    const a = assessFalseSuccess([
      { activityType: 'code_review_l1', verdict: 'approved', evidenceCount: 0 },
      { activityType: 'local_verification', verdict: 'rejected', evidenceCount: 0 },
    ]);
    expect(a.suspected).toBe(true);
    expect(a.approvingReviewers).toEqual(['code_review_l1']);
    expect(a.rejectingVerifiers).toEqual(['local_verification']);
    expect(a.minReviewerEvidence).toBe(0);
  });

  it('does not suspect when reviewer and verifier agree', () => {
    expect(
      assessFalseSuccess([
        { activityType: 'code_review_l1', verdict: 'approved', evidenceCount: 2 },
        { activityType: 'local_verification', verdict: 'approved', evidenceCount: 0 },
      ]).suspected,
    ).toBe(false);
    expect(
      assessFalseSuccess([
        { activityType: 'code_review_l1', verdict: 'rejected', evidenceCount: 0 },
        { activityType: 'local_verification', verdict: 'rejected', evidenceCount: 0 },
      ]).suspected,
    ).toBe(false);
  });

  it('reports null evidence floor when no reviewer approved', () => {
    expect(
      assessFalseSuccess([
        { activityType: 'local_verification', verdict: 'approved', evidenceCount: 0 },
      ]).minReviewerEvidence,
    ).toBeNull();
  });
});
