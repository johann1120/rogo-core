// `review.ready_check@1` (`audit@5`, design-review-convergence 8.8): one row per item a run's
// "ready for review?" turn answered, with whether a later reviewer of the same scope disputed it
// anyway — an obligation by a later attestation of that producer, a thread by a later finding that
// continues it or a close that keeps it open. Never fails; the metrics compare what the turn
// changed with what was disputed after it.

import { describe, expect, it } from 'vitest';

import { reviewReadyCheck } from '../../../src/run-insights/core/run-audit/checks/review-ready-check.js';
import { attemptOf, viewOf } from '../../fixtures/run-records/views.js';

const readyCheck = [
  { ref: 'chk.retry#1', outcome: 'changed', proof: 'src/retry.ts:14 — MAX = 3' },
  { ref: 'chk.retry#2', outcome: 'confirmed', proof: 'test retries stop at 3' },
  { ref: 'std.api#1', outcome: 'changed', proof: 'error shape fixed' },
  { ref: 'T1', outcome: 'changed', proof: 'cap moved into the runner' },
  { ref: 'T2', outcome: 'confirmed', proof: 'P2.S1 says so' },
  { ref: 'weakest-1', outcome: 'confirmed', proof: 'covered by the load test' },
];

function view() {
  return viewOf({
    attempts: [
      attemptOf(
        {
          activityType: 'solution_architect',
          activityRecordId: 'sa-1',
          outputData: { payload: { readyCheck } },
        },
        0,
        5,
      ),
      // The review after it: disputes the confirmed #2 (a miss) and continues T1 (a change that
      // did not settle it); confirms #1. Its own ready turn changed c1.
      attemptOf(
        {
          activityType: 'design_review_l2',
          activityRecordId: 'dr-1',
          outputData: {
            payload: {
              comments: [{ id: 'c1', kind: 'must_fix', threadId: 'T1', comment: ['still'] }],
              closes: [{ threadId: 'T2', outcome: 'resolved', why: 'ok' }],
              readyCheck: [{ ref: 'c1', outcome: 'changed', proof: 'anchored' }],
            },
            upstreamConformance: [
              {
                activityType: 'solution_architect',
                obligationId: 'chk.retry#1',
                assessment: 'confirmed',
              },
              {
                activityType: 'solution_architect',
                obligationId: 'chk.retry#2',
                assessment: 'disputed',
              },
              // Another producer's list: not this run's answer.
              {
                activityType: 'release_planner',
                obligationId: 'std.api#1',
                assessment: 'disputed',
              },
            ],
          },
        },
        10,
        5,
      ),
      // A review BEFORE the doer was decided is not "later".
      attemptOf(
        {
          activityType: 'design_review_ops',
          activityRecordId: 'ops-0',
          outputData: {
            payload: { comments: [{ id: 'c9', kind: 'must_fix', threadId: 'T2', comment: ['x'] }] },
            upstreamConformance: [],
          },
        },
        1,
        2,
      ),
    ],
  });
}

describe('review.ready_check@1', () => {
  it('rows: each item, its outcome and whether a later reviewer disputed it', () => {
    const result = reviewReadyCheck.run(view());
    expect(reviewReadyCheck.severity).toBe('advisory');
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    const rows = (result.rows ?? []).map((row) => [
      row['activityType'],
      row['role'],
      row['ref'],
      row['kind'],
      row['outcome'],
      row['disputedLater'],
      row['disputedBy'],
    ]);
    expect(rows).toEqual([
      ['solution_architect', 'doer', 'chk.retry#1', 'obligation', 'changed', false, null],
      [
        'solution_architect',
        'doer',
        'chk.retry#2',
        'obligation',
        'confirmed',
        true,
        'design_review_l2',
      ],
      ['solution_architect', 'doer', 'std.api#1', 'obligation', 'changed', false, null],
      ['solution_architect', 'doer', 'T1', 'thread', 'changed', true, 'design_review_l2'],
      ['solution_architect', 'doer', 'T2', 'thread', 'confirmed', false, null],
      ['solution_architect', 'doer', 'weakest-1', 'other', 'confirmed', null, null],
      ['design_review_l2', 'reviewer', 'c1', 'other', 'changed', null, null],
    ]);
    expect(result.metrics).toEqual({
      runs: 2,
      items: 7,
      confirmed: 3,
      changed: 4,
      changedDisputedLater: 1,
      changedHeld: 2,
      confirmedDisputedLater: 1,
    });
  });

  it('is not applicable to a record no ready turn answered', () => {
    const result = reviewReadyCheck.run(
      viewOf({
        attempts: [attemptOf({ activityType: 'developer', outputData: { payload: {} } })],
      }),
    );
    expect(result.status).toBe('not_applicable');
    expect(result.rows).toEqual([]);
  });

  it('reads a person’s structured verdict and an interactive submission too', () => {
    const result = reviewReadyCheck.run(
      viewOf({
        attempts: [
          attemptOf({
            activityType: 'release_planner',
            outputData: {
              submitted: { readyCheck: [{ ref: 'T3', outcome: 'confirmed', proof: 'p' }] },
            },
          }),
        ],
      }),
    );
    expect(result.rows?.map((row) => row['ref'])).toEqual(['T3']);
  });
});
