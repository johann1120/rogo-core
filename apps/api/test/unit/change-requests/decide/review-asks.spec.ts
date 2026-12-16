// What a review asked its producer to change, as the snapshot serves it on the record
// (`recordReviewAsks`): every review contract's own asks for its stored payload — the same the
// gate ledger carries to the producer — only on a rejection, null for a record that is no
// structured review.

import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { recordReviewAsks } from '../../../../src/change-requests/core/decide/gate-ledger/review-asks.js';
import { codeReview, designReview, planReview } from '../../../_helpers/gate-trail.js';

beforeAll(() => {
  registerActivityContracts();
});

const facts = (asks: ReturnType<typeof recordReviewAsks>) => asks?.map((a) => a.facts) ?? null;

describe('recordReviewAsks', () => {
  it('a code review that sent its phase back: each finding, at its file and line', () => {
    const asks = recordReviewAsks('code_review_l3', {
      payload: codeReview('revise', [
        {
          id: 'F1',
          file: 'src/rollout.ts',
          line: 64,
          finding: ['The fixed-reason diagnostic is absent.', 'It forwards the raw error.'],
          severity: 'blocking',
        },
      ]),
    });
    expect(asks).toEqual([
      expect.objectContaining({
        at: 'src/rollout.ts:64',
        file: 'src/rollout.ts',
        weight: 'blocking',
        rank: 'blocker',
        id: 'F1',
        facts: ['The fixed-reason diagnostic is absent.', 'It forwards the raw error.'],
      }),
    ]);
  });

  it('every level of a review reads the same: L1, L2, L3', () => {
    const payload = codeReview('revise', [
      { id: 'F1', file: 'a.ts', line: 1, finding: ['Wrong.'], severity: 'major' },
    ]);
    for (const level of ['code_review_l1', 'code_review_l2', 'code_review_l3']) {
      expect(facts(recordReviewAsks(level, { payload }))).toEqual([['Wrong.']]);
    }
  });

  it('a design and a detailed design review: must-fixes and questions, never a suggestion', () => {
    const payload = designReview('revise', [
      { id: 'c1', sectionId: 'design#approach', comment: ['No bound.'], kind: 'must_fix' },
      { id: 'c2', sectionId: 'design#risks', comment: ['Who owns it?'], kind: 'question' },
      { id: 'c3', sectionId: 'design#risks', comment: ['Consider jitter.'], kind: 'suggestion' },
    ]);
    for (const type of ['design_review_l3', 'detailed_design_review_l3']) {
      const asks = recordReviewAsks(type, { structuredVerdict: payload });
      expect(asks?.map((a) => [a.at, a.rank, a.facts])).toEqual([
        ['design#approach', 'blocker', ['No bound.']],
        ['design#risks', 'major', ['Who owns it?']],
      ]);
    }
  });

  it('a plan review: its comments', () => {
    const asks = recordReviewAsks('plan_review_l3', {
      payload: planReview('revise', [{ id: 'p1', comment: ['Phase 2 lacks a test.'] }]),
    });
    expect(facts(asks)).toEqual([['Phase 2 lacks a test.']]);
  });

  it('a final review: its issues', () => {
    const asks = recordReviewAsks('cr_reviewer', {
      payload: {
        decision: 'rejected',
        comments: ['The migration never landed.'],
        issues: [
          {
            severity: 'blocker',
            description: ['The migration in phase 2 is missing.'],
            files: ['prisma/schema.prisma'],
          },
        ],
      },
    });
    expect(asks?.map((a) => [a.rank, a.facts])).toEqual([
      ['blocker', ['The migration in phase 2 is missing.']],
    ]);
  });

  it('an approval asks for nothing', () => {
    expect(recordReviewAsks('code_review_l3', { payload: codeReview('approve') })).toEqual([]);
  });

  it('no structured review: a doer, a report step, no payload, a payload its spec refuses', () => {
    expect(recordReviewAsks('developer', { payload: { summary: ['x'] } })).toBeNull();
    expect(recordReviewAsks('local_verification', { checks: [] })).toBeNull();
    expect(recordReviewAsks('code_review_l3', null)).toBeNull();
    expect(recordReviewAsks('code_review_l3', { payload: { findings: 'none' } })).toBeNull();
    expect(recordReviewAsks('not_an_activity', { payload: {} })).toBeNull();
  });
});
