// The registered contracts' reading of a stored delivery, as the run audit's review-cycle checks
// read it (verified-review-cycle 0.5, `review-protocol-reads.ts`): the parts a detailed design's
// revise changed (its adapter's `whatChanged`), which of them a review's anchor names (`partsAt`
// and `partMatches`), and where a detailed design review's findings point. Null — never a guess —
// for an unknown contract, a payload its stored schema does not read, or the wrong side.

import { beforeAll, describe, expect, it } from 'vitest';
import { detailedDesignReviewContract } from '../../../../src/change-requests/core/activities/design-review/contract.js';
import { detailedDesignContract } from '../../../../src/change-requests/core/activities/detailed-design/contract.js';
import { nullDetailedDesignPayload } from '../../../../src/change-requests/core/activities/detailed-design/null-payload.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { reviewProtocolReads } from '../../../../src/change-requests/core/structured-contract/review-protocol-reads.js';

beforeAll(() => {
  registerActivityContracts();
});

const BASE = nullDetailedDesignPayload('full', {
  highLevel: null,
  triage: { depth: 'full', requiredAnalyses: [] },
});

function stored(payload: unknown, contractId = detailedDesignContract.id): Record<string, unknown> {
  return { contractId, payload };
}

function reviewOf(sectionIds: string[]): Record<string, unknown> {
  return stored(
    {
      verdict: 'revise',
      revisionId: 1,
      conditions: [],
      comments: sectionIds.map((sectionId, i) => ({
        id: `c${String(i + 1)}`,
        doc: 'design/detailed-design.md',
        sectionId,
        comment: ['fix it'],
        kind: 'must_fix',
      })),
      mustAnswer: [],
      documentConformance: [],
      upstreamConformance: [],
    },
    detailedDesignReviewContract.id,
  );
}

describe('reviewProtocolReads', () => {
  it('names the parts a revise changed, in the doer’s own vocabulary', () => {
    const revised = { ...BASE, summary: ['A reworded summary.'] };
    expect(reviewProtocolReads.changedParts(stored(BASE), stored(revised))).toEqual(['summary']);
    expect(reviewProtocolReads.changedParts(stored(BASE), stored(BASE))).toEqual([]);
  });

  it('names the changed parts an anchor names, through the doer’s partsAt', () => {
    const revised = stored({ ...BASE, summary: ['A reworded summary.'] });
    expect(
      reviewProtocolReads.partsChangedAt('detailed-design#summary', revised, ['summary']),
    ).toEqual(['summary']);
    expect(
      reviewProtocolReads.partsChangedAt('detailed-design#files', revised, ['summary']),
    ).toEqual([]);
    // A review's anchor as stored: the bare section id.
    expect(reviewProtocolReads.partsChangedAt('summary', revised, ['summary'])).toEqual([
      'summary',
    ]);
    expect(
      reviewProtocolReads.partsChangedAt('files', revised, ['file src/a.ts', 'summary']),
    ).toEqual(['file src/a.ts']);
  });

  it('reads a review’s findings’ anchors by id', () => {
    const anchors = reviewProtocolReads.findingAnchorsOf(reviewOf(['summary', 'files']));
    expect(anchors).toEqual(
      new Map([
        ['c1', 'summary'],
        ['c2', 'files'],
      ]),
    );
  });

  it('says nothing it cannot read: an unknown contract, a bad payload, the wrong side', () => {
    expect(reviewProtocolReads.changedParts(stored(BASE, 'nope@1'), stored(BASE))).toBeNull();
    expect(reviewProtocolReads.changedParts(stored({ bad: true }), stored(BASE))).toBeNull();
    expect(reviewProtocolReads.changedParts({}, stored(BASE))).toBeNull();
    expect(reviewProtocolReads.findingAnchorsOf(stored(BASE))).toBeNull();
    expect(reviewProtocolReads.partsChangedAt('summary', reviewOf([]), ['summary'])).toBeNull();
    // A review whose stored schema refuses it (a comment with no section) reads as nothing.
    const unread = reviewOf(['summary']);
    const payload = unread['payload'] as { comments: Record<string, unknown>[] };
    delete payload.comments[0]?.['sectionId'];
    expect(reviewProtocolReads.findingAnchorsOf(unread)).toBeNull();
  });
});
