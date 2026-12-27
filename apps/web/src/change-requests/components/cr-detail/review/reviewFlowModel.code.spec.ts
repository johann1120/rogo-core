import { describe, expect, it } from 'vitest';

import { recordedChecksOf } from '../../../lib/validationRecord';
import {
  codeFixSnapshot,
  DEVELOPER,
  developed,
  FIX_SUMMARY,
  fixingReview,
  handoffReview,
  handoffSnapshot,
  independentApproval,
  publishedFix,
  verified,
} from './__fixtures__/developerReviewAndFix';
import { DESIGN, reviewAndFixSnapshot, reviewOne } from './__fixtures__/reviewAndFix';
import {
  correctedByReviewer,
  correctedVerdictWords,
  flowVerdictWords,
  levelWords,
  outcomeWords,
  reviewFlowPath,
  turnHeadline,
} from './reviewFlowModel';
import { whatItFixed, whoReviewsNext } from './whatItFixed';

const none = () => null;

describe('levelWords', () => {
  it('names each level in its own words, and any other level plainly', () => {
    expect(levelWords({ producer: DESIGN })).toMatchObject({ doer: 'designer', work: 'design' });
    expect(levelWords({ producer: DEVELOPER })).toMatchObject({
      doer: 'developer',
      work: 'code',
      compares: 'files',
      independentCheck: false,
    });
    expect(levelWords({ producer: 'release_planner' })).toMatchObject({
      doer: 'author',
      work: 'work',
      compares: null,
    });
    expect(outcomeWords('sent_back', 'success', levelWords({ producer: DEVELOPER }))).toBe(
      'sent it back to the developer',
    );
    expect(flowVerdictWords('sent_back', levelWords({ producer: DESIGN }))).toBe(
      'Sent back to the designer',
    );
  });
});

describe('what a review did', () => {
  it.each([
    ['a fix', fixingReview(), 'Corrected by the reviewer', 'corrected by the reviewer'],
    ['a published fix', publishedFix(), 'Reviewer revision', null],
    ['an independent approval', independentApproval(), null, null],
    ['a handoff verdict', handoffReview(), null, null],
    ['a failed fix', fixingReview({ status: 'failed' }), null, null],
    ['a corrected design', reviewOne(), 'Corrected by the reviewer', 'corrected by the reviewer'],
  ])('%s', (_name, record, headline, verdict) => {
    expect(turnHeadline(record)).toBe(headline);
    expect(correctedVerdictWords(record)).toBe(verdict);
    expect(correctedByReviewer(record)).toBe(verdict !== null);
  });
});

describe('the path of a phase’s code', () => {
  it('reads the draft, the fix and the independent approval', () => {
    const path = reviewFlowPath(
      [developed, verified(1), fixingReview(), publishedFix(), verified(2), independentApproval()],
      none,
    );
    expect(path).toMatchObject({ reviewerRevisions: 1, sendBacks: 0, verdict: 'approved' });
    expect(path?.draft?.id).toBe('dev-1');
    expect(path?.turns.map((t) => [t.outcome, t.publication?.id ?? null])).toEqual([
      ['revised', 'dev-2'],
      ['approved', null],
    ]);
    expect(path?.words.doer).toBe('developer');
  });

  it('counts a delivery a red check asked for as a send-back, once per round', () => {
    const redelivered = {
      ...developed,
      id: 'dev-3',
      inputData: { parameters: { cycle: 3 } },
    };
    const path = reviewFlowPath(
      [developed, fixingReview(), publishedFix(), verified(2, false), redelivered, redelivered],
      none,
    );
    expect(path).toMatchObject({ reviewerRevisions: 1, sendBacks: 1 });
  });

  it('is no path for a handoff', () => {
    expect(reviewFlowPath([developed, handoffReview()], none)).toBeNull();
  });
});

describe('what the reviewer fixed, and who is next', () => {
  it('takes a code fix from the reviewer’s own report', () => {
    const snap = codeFixSnapshot();
    expect(whatItFixed(fixingReview(), snap)).toEqual(FIX_SUMMARY);
    expect(whoReviewsNext(fixingReview(), snap)).toBe(
      'It approved nothing. Developer reviews the revision in turn 2.',
    );
    expect(whoReviewsNext(fixingReview(), codeFixSnapshot({ second: null }))).toBe(
      'It approved nothing. A different reviewer checks the revision next.',
    );
  });

  it('compares the two stored designs for a design', () => {
    expect(whatItFixed(reviewOne(), reviewAndFixSnapshot())).toEqual([
      'Summary changed',
      'How it works changed',
      'src/retry.ts changed',
      'src/backoff.ts added',
      'R1 changed',
    ]);
  });

  it('is nothing for an approval, a published fix, a handoff and no record', () => {
    const snap = handoffSnapshot();
    for (const record of [independentApproval(), publishedFix(), handoffReview(), null]) {
      expect(whatItFixed(record, snap)).toEqual([]);
    }
  });
});

describe('recordedChecksOf', () => {
  it('reads the fixing review’s checks and the published fix’s, in order', () => {
    expect(recordedChecksOf(fixingReview()).runs.map((r) => r.outcome)).toEqual([
      'failed',
      'passed',
    ]);
    const published = recordedChecksOf(publishedFix());
    expect(published.runs.map((r) => r.outcome)).toEqual(['unavailable']);
    expect(published.unavailable.map((u) => u.reason)).toEqual(['the sandbox did not start']);
  });

  it('is empty for a record with none and for no record', () => {
    expect(recordedChecksOf(developed)).toEqual({ runs: [], unavailable: [] });
    expect(recordedChecksOf(null)).toEqual({ runs: [], unavailable: [] });
  });
});
