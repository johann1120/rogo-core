import { findingOrigin } from '../../src/change-requests/core/review-protocol/finding-projection.js';

export function projectedReview(
  activityType: string,
  producer: string,
  id: string,
  previous?: string,
) {
  const first = findingOrigin(previous ?? id, 'a').id;
  const second = findingOrigin(previous ?? id, 'b').id;
  const failedList = (previous ? ['again', 'new'] : ['a', 'b']).map((findingId) => ({
    source: 'reviewer',
    reviewer: activityType,
    producer,
    obligationId: 'dd.doc#1',
    reason: 'missing',
    anchor: 'a:1',
    ledgerDigest: null,
    deliveryRecordId: 'd1',
    findingId,
    origin: {
      ...findingOrigin(id, findingId),
      ...(findingId === 'again' && { predecessor: second }),
    },
    problem:
      findingId === 'again'
        ? 'Reworded without a match'
        : 'Identical. Add a guard. Test the guard.',
    toHold: 'Must handle null',
  }));
  const closedRows = previous
    ? [
        { id: first, status: 'closed', evidence: ['a:1'] },
        { id: second, status: 'not_closed', note: 'Still missing' },
      ]
    : [];
  const comments = failedList.map((item) => ({
    id: item.findingId,
    kind: 'must_fix',
    obligationId: item.obligationId,
    comment: [item.problem],
    ...(item.findingId === 'new' && {
      relevance: {
        basis: 'obligation',
        source: item.obligationId,
        path: 'null input',
        failure: 'throws',
        impact: 'crash',
        evidence: ['a:2'],
        missedOriginal: 'missed null case',
      },
    }),
  }));
  return {
    id,
    activityType,
    outputData: {
      identity: { side: 'reviewer' },
      decision: 'rejected',
      run: { findingProtocol: 2 },
      payload: { comments, closedRows, verdict: 'revise' },
      failedList,
      attestations: {
        upstreamConformance: [
          {
            activityType: producer,
            obligationId: 'dd.doc#1',
            assessment: 'disputed',
            reason: 'missing',
          },
        ],
      },
    },
  };
}
