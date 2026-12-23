import { describe, expect, it } from 'vitest';
import { findingHistoryOf } from '../../../../src/change-requests/core/review-protocol/finding-history.js';
import { findingOrigin } from '../../../../src/change-requests/core/review-protocol/finding-projection.js';

function raised(findingId: string, recordId = 'r1', predecessor?: string) {
  return {
    source: 'reviewer',
    origin: { ...findingOrigin(recordId, findingId), predecessor },
    reviewer: 'review',
    producer: 'developer',
    findingId,
    obligationId: 'one',
    reason: 'same',
    problem: 'same text',
    toHold: 'test ' + findingId,
    deliveryRecordId: 'opening',
    ledgerDigest: null,
    anchor: 'a:1',
  };
}
function record(
  id: string,
  side: 'reviewer' | 'doer',
  payload: unknown,
  failedList: unknown[] = [],
) {
  return {
    id,
    activityType: side === 'doer' ? 'developer' : 'review',
    outputData: {
      shape: 'structured',
      contractId: side === 'reviewer' ? 'code_review@1' : 'developer@1',
      identity: { side },
      run: { findingProtocol: 2 },
      payload,
      ...(side === 'reviewer' && { failedList }),
    },
  };
}
describe('the finding projection', () => {
  it('keeps both original remedies through the answer, review and scoped human decision', () => {
    const a = raised('a');
    const b = { ...raised('b'), producer: 'developer@phase-2' };
    const review = record('r1', 'reviewer', {}, [a, b]);
    const reply = record('d2', 'doer', {
      responses: [
        { id: a.origin.id, status: 'fixed', proof: 'covered', parts: ['a'] },
        { id: b.origin.id, status: 'disputed', proof: 'guarded', parts: [] },
      ],
    });
    const next = { ...raised('b2', 'r2', b.origin.id), producer: b.producer };
    const judged = record(
      'r2',
      'reviewer',
      {
        closedRows: [
          { id: a.origin.id, status: 'closed', evidence: ['a:1'] },
          { id: b.origin.id, status: 'not_closed', note: 'another caller at a:3' },
        ],
      },
      [next],
    );
    expect(findingHistoryOf([review]).map((row) => row.id)).toEqual([a.origin.id, b.origin.id]);
    expect(findingHistoryOf([review, reply]).map((row) => row.owner)).toEqual([
      'reviewer',
      'reviewer',
    ]);
    const records = [review, reply, judged];
    expect(findingHistoryOf(records)).toMatchObject([
      { status: 'closed', owner: null, response: { proof: 'covered' } },
      { status: 'not_closed', owner: null },
      { id: next.origin.id, owner: 'person', response: { proof: 'guarded' } },
    ]);
    const answer = {
      findingId: next.origin.id,
      deliveryRecordId: 'd2',
      decision: 'accept_dispute',
      reason: 'the caller is guarded',
    };
    const accepted = {
      ...record('r3', 'reviewer', {}),
      inputData: { parameters: { findingAnswers: [answer] } },
    };
    expect(findingHistoryOf([...records, accepted]).at(-1)).toMatchObject({
      status: 'accepted_dispute',
      owner: null,
      operator: { reason: answer.reason },
    });
  });
  it('does not infer a protocol from the id or closure from an empty verdict', () => {
    const old = record('legacy', 'reviewer', {}, [raised('a', 'legacy')]);
    expect(findingHistoryOf([{ ...old, outputData: { ...old.outputData, run: {} } }])).toEqual([]);
    expect(findingHistoryOf([old, record('r2', 'reviewer', {})])).toMatchObject([
      { status: 'open', owner: 'doer' },
    ]);
  });
});
