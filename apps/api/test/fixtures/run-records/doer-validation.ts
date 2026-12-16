// A design gate whose doer ran its in-session checks (in-session-doer-validation 10.4): fixture
// views for `doer.claims@1` and `review.ready_check@2`. solution_architect answers a stamped list
// of eight obligations; its submit was refused once by the gate (naming chk.retry#1) and once by
// the schema; its ready-for-review turn answered four items; the judge ran two rounds — the record
// on the draft (`validationRecord`) and the delivery's summary (`validation`) as the server writes
// them. design_review_l1 attests the list after it.
//
//   chk.retry#1  must  holds, code checked; the judge supports it
//   chk.retry#2  must  holds; the judge contradicted it in round 1, the doer fixed the answer and
//                      round 2 supports it — judged and fixed
//   chk.retry#3  must  holds; unsupported in round 1, the doer kept it and replied — answered
//   chk.retry#4  must  holds; contradicted in round 1, delivered as it was, no reply — unresolved
//   chk.retry#5  must  contradicted in round 1, then answered not_applicable: the delivered answer
//                      is no `must` holds, so the judge never saw it again — not re-judged
//   std.api#1    must  holds; contradicted, and a follow-up bound dropped the call
//   std.api#2    explain holds; the review confirms it with a reason and its own locator
//   std.api#3    explain not_applicable; the review confirms it with a reason
//   doc.x#1      must  holds; the judge timed out (not_checked); the review confirms it with a
//                      reason but no locator — the doer's word alone

import type {
  AttemptView,
  RecordView,
} from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { attemptOf, viewOf } from './views.js';

type Row = Record<string, unknown>;

export const SA = 'solution_architect';
export const L1 = 'design_review_l1';

function obligation(id: string, level: string): Row {
  const [documentId = id, n = '1'] = id.split('#');
  return { id, documentId, n: Number(n), level };
}

const LIST = [
  obligation('chk.retry#1', 'must'),
  obligation('chk.retry#2', 'must'),
  obligation('chk.retry#3', 'must'),
  obligation('chk.retry#4', 'must'),
  obligation('chk.retry#5', 'must'),
  obligation('std.api#1', 'must'),
  obligation('std.api#2', 'explain'),
  obligation('std.api#3', 'explain'),
  obligation('doc.x#1', 'must'),
];

function item(n: number, status: string, verified: string, extra: Row = {}): Row {
  return {
    n,
    status,
    verified,
    ...(status === 'holds' && { locator: `src/file-${String(n)}.ts:${String(n * 10)}` }),
    ...(status !== 'holds' && { reason: 'does not apply' }),
    ...extra,
  };
}

const CONFORMANCE = [
  {
    documentId: 'chk.retry',
    status: 'holds',
    verified: 'checked',
    items: [
      item(1, 'holds', 'checked'),
      item(2, 'holds', 'not_checked'),
      item(3, 'holds', 'not_checked', { judgeReply: 'The cap is the queue’s, cited at line 30.' }),
      item(4, 'holds', 'not_checked'),
      item(5, 'not_applicable', 'not_checked'),
    ],
  },
  {
    documentId: 'std.api',
    status: 'holds',
    verified: 'not_checked',
    items: [
      item(1, 'holds', 'not_checked'),
      item(2, 'holds', 'not_checked'),
      item(3, 'not_applicable', 'not_checked'),
    ],
  },
  {
    documentId: 'doc.x',
    status: 'holds',
    verified: 'not_checked',
    items: [item(1, 'holds', 'not_checked')],
  },
];

function result(round: number, obligationId: string, result: string, extra: Row = {}): Row {
  return {
    round,
    obligationId,
    documentId: obligationId.split('#')[0],
    level: 'must',
    locator: 'src/file.ts:1',
    workDigest: `${obligationId}@${String(round)}`,
    result,
    at: '2026-10-05T10:03:00.000Z',
    ...extra,
  };
}

const RECORD = {
  version: 1,
  activityRecordId: 'sa-1',
  judge: {
    rounds: [
      {
        round: 1,
        startedAt: '2026-10-05T10:02:00.000Z',
        finishedAt: '2026-10-05T10:03:00.000Z',
        calls: 3,
        asked: [],
        exchange: 'sent',
      },
      {
        round: 2,
        startedAt: '2026-10-05T10:04:00.000Z',
        finishedAt: '2026-10-05T10:04:30.000Z',
        calls: 1,
        asked: [],
        exchange: 'sent',
      },
    ],
    results: [
      result(1, 'chk.retry#1', 'supports'),
      result(1, 'chk.retry#2', 'contradicts', { sentence: 'The retry has no ceiling.' }),
      result(1, 'chk.retry#3', 'unsupported'),
      result(1, 'chk.retry#4', 'contradicts'),
      result(1, 'chk.retry#5', 'contradicts'),
      result(1, 'std.api#1', 'dropped', { call: 'contradicts', reason: 'host' }),
      result(1, 'doc.x#1', 'not_checked', { reason: 'timeout' }),
      result(2, 'chk.retry#2', 'supports'),
    ],
    replies: [
      {
        obligationId: 'chk.retry#3',
        round: 1,
        workDigest: 'chk.retry#3@1',
        reply: 'kept',
        at: '2026-10-05T10:04:00.000Z',
      },
    ],
  },
  readyCheck: [],
  droppedFollowUps: [],
};

function delivered(
  obligationId: string,
  workDigest: string,
  outcome: string,
  extra: Row = {},
): Row {
  return {
    obligationId,
    documentId: obligationId.split('#')[0],
    level: 'must',
    locator: 'src/file.ts:1',
    workDigest,
    result: outcome,
    ...extra,
  };
}

const SUMMARY = {
  version: 1,
  judge: {
    rounds: 2,
    calls: 4,
    answers: [
      delivered('chk.retry#1', 'chk.retry#1@1', 'supports', { round: 1 }),
      delivered('chk.retry#2', 'chk.retry#2@2', 'supports', { round: 2 }),
      delivered('chk.retry#3', 'chk.retry#3@1', 'unsupported', {
        round: 1,
        reply: 'The cap is the queue’s, cited at line 30.',
      }),
      delivered('chk.retry#4', 'chk.retry#4@1', 'contradicts', {
        round: 1,
        sentence: 'The cited line sets no limit.',
      }),
      delivered('std.api#1', 'std.api#1@1', 'dropped', {
        round: 1,
        call: 'contradicts',
        reason: 'host',
      }),
      delivered('doc.x#1', 'doc.x#1@1', 'not_checked', { round: 1, reason: 'timeout' }),
    ],
  },
  readyCheck: [],
  droppedFollowUps: [],
};

export const READY_CHECK = [
  { ref: 'chk.retry#1', outcome: 'confirmed', proof: 'src/file-1.ts:10' },
  { ref: 'chk.retry#3', outcome: 'changed', proof: 'the queue caps it' },
  { ref: 'T1', outcome: 'changed', proof: 'the cap moved' },
  { ref: 'weakest-1', outcome: 'confirmed', proof: 'covered' },
];

export const REJECTIONS = [
  { kind: 'gate', issues: [], codes: ['evidence_not_found'], obligationIds: ['chk.retry#1'] },
  {
    kind: 'schema',
    issues: [{ path: 'documentConformance.0', code: 'too_big' }],
    codes: ['too_big'],
  },
];

export function architect(over: Partial<AttemptView> = {}): AttemptView {
  return attemptOf(
    {
      activityType: SA,
      activityRecordId: 'sa-1',
      stepKey: `default-cr-5--${SA}/cycle-1`,
      submitRejections: REJECTIONS,
      outputData: {
        payload: { readyCheck: READY_CHECK },
        documentConformance: CONFORMANCE,
        obligationLedger: { digest: 'list-1', obligations: LIST },
        validationRecord: RECORD,
        validation: SUMMARY,
      },
      ...over,
    },
    0,
    5,
  );
}

function attest(obligationId: string, assessment: string, extra: Row = {}): Row {
  return {
    activityType: SA,
    documentId: obligationId.split('#')[0],
    obligationId,
    assessment,
    ...extra,
  };
}

export function reviewer(): AttemptView {
  return attemptOf(
    {
      activityType: L1,
      activityRecordId: 'l1-1',
      stepKey: `default-cr-5--${L1}/cycle-1`,
      outputData: {
        payload: { verdict: 'revise', comments: [] },
        attestedLedgers: { [SA]: 'list-1' },
        upstreamConformance: [
          attest('chk.retry#1', 'confirmed'),
          attest('chk.retry#4', 'disputed', { reason: 'the line sets no limit' }),
          attest('std.api#2', 'confirmed', {
            reason: 'the error shape is there',
            locator: 'src/api.ts:4',
          }),
          attest('std.api#3', 'confirmed', { reason: 'no API in this change' }),
          attest('doc.x#1', 'confirmed', { reason: 'looks right' }),
        ],
      },
    },
    10,
    5,
  );
}

export function gateView(): RecordView {
  return viewOf({ attempts: [architect(), reviewer()] });
}

// The same doer as a record written before 5.6 and 1.6's refusal ids: no judge, a gate refusal
// that names no obligation.
export function olderView(): RecordView {
  const doer = architect({
    submitRejections: [{ kind: 'gate', issues: [], codes: ['evidence_not_found'] }],
  });
  const output = { ...doer.outputData };
  delete output['validation'];
  delete output['validationRecord'];
  doer.outputData = output;
  return viewOf({ attempts: [doer, reviewer()] });
}
