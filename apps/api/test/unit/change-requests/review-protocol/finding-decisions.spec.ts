import {
  type ClosedRow,
  type FindingResponse,
  reviewFindingDecisionSchema,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { FailedEntry } from '../../../../src/change-requests/core/review-protocol/failed-list.js';
import {
  decisionRefusal,
  outstandingFindings,
} from '../../../../src/change-requests/core/review-protocol/finding-decisions.js';
import { findingOrigin } from '../../../../src/change-requests/core/review-protocol/finding-projection.js';
import { responsesIn } from '../../../../src/change-requests/core/review-protocol/finding-responses.js';
import {
  applyFindingAnswer,
  contestedFindings,
  findingToDecide,
} from '../../../../src/change-requests/core/review-protocol/finding-routing.js';

function entry(local: string, record = 'r1', previous?: string) {
  return {
    source: 'reviewer' as const,
    reviewer: 'review',
    producer: 'developer',
    obligationId: 'same',
    reason: 'incorrect',
    toHold: 'reject unsafe value',
    anchor: 'a:2',
    findingId: local,
    origin: {
      ...findingOrigin(record, local),
      ...(previous !== undefined && { predecessor: previous }),
    },
    deliveryRecordId: 'd1',
    ledgerDigest: null,
  };
}
const a = entry('a');
const b = entry('b');
const id = a.origin.id;
const close: ClosedRow = { id, status: 'closed', evidence: ['a:2'] };
const dispute: FindingResponse = {
  id,
  parts: [],
  status: 'disputed',
  proof: 'only reached with trusted literals',
};
const accept: ClosedRow = {
  id,
  status: 'accepted_dispute',
  note: 'all callers are constants',
  evidence: [],
};
const keep: ClosedRow = { id, status: 'not_closed', note: 'caller b is dynamic', evidence: [] };
const link = { blocking: true, predecessor: id };
const owed = [{ id, response: dispute }];

const answer = (...rows: ClosedRow[]) => [{ reviewer: 'review', rows }];
describe('individual decisions', () => {
  it('requires exact answers, evidence, reason and consistent response', () => {
    expect(decisionRefusal([accept], owed, [])).toBeNull();
    expect(decisionRefusal([keep], owed, [link])).toBeNull();
    for (const invalid of [
      [],
      [close],
      [accept, accept],
      [{ ...accept, note: ' ' }],
      [{ ...accept, id: 'foreign' }],
      [keep],
    ])
      expect(decisionRefusal(invalid, owed, [])).not.toBeNull();
    expect(decisionRefusal([accept], owed, [link])).not.toBeNull();
    expect(decisionRefusal([close], [{ id, response: { status: 'blocked' } }], [])).not.toBeNull();
    expect(decisionRefusal([{ ...close, evidence: [] }], [{ id }], [])).not.toBeNull();
    expect(decisionRefusal([close], [{ id }], [])).toBeNull();
  });
  it('preserves a sibling and rejects superseded and duplicate answers', () => {
    const next = entry('a', 'r2', id);

    expect(outstandingFindings([a, b], [], answer(accept))).toEqual([b]);
    expect(outstandingFindings([a, b], [], answer(close, close))).toEqual([a, b]);
    expect(outstandingFindings([next, b], [], answer(close))).toEqual([next, b]);
  });
  it('reads all 100 decisions and proof without requiring a fake edit', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ ...accept, id: String(i) }));
    expect(reviewFindingDecisionSchema.array().max(100).parse(rows)).toEqual(rows);
    expect(responsesIn({ payload: { responses: [dispute] } })).toEqual([dispute]);
  });
  it.each([
    'blocked',
    'disputed',
  ] as const)('routes %s after checks; consumes once and leaves siblings intact', (status) => {
    const next = entry('a', 'r2', id);
    const answers = [{ reviewer: 'review', rows: [keep] }];
    const pendingFindings = contestedFindings([next, b], [{ ...dispute, status }], answers, 'd2');
    const failedList: FailedEntry[] = [
      next,
      b,
      { source: 'verifier', reviewer: 'check', output: 'red', files: [], recordId: 'v' },
    ];
    const work = { pendingFindings, failedList, producerDeliveryRecordId: 'd2' };
    expect(findingToDecide(work)).toBeUndefined();
    failedList.pop();
    expect(findingToDecide(work)).toMatchObject({
      findingId: next.origin.id,
      response: dispute.proof,
      reviewerReason: keep.note,
      status,
    });
    const decision = {
      findingId: next.origin.id,
      deliveryRecordId: 'd2',
      reason: 'owner checked',
      decision: 'accept_dispute' as const,
    };
    expect(() => applyFindingAnswer(work, { ...decision, deliveryRecordId: 'old' })).toThrow();
    if (status === 'blocked') expect(() => applyFindingAnswer(work, decision)).toThrow();
    expect(
      applyFindingAnswer(work, {
        ...decision,
        decision: status === 'blocked' ? 'require_fix' : 'accept_dispute',
      }),
    ).toBe('revise');
    expect(work.failedList).toEqual(status === 'blocked' ? [next, b] : [b]);
    expect(() => applyFindingAnswer(work, decision)).toThrow();
  });
});
