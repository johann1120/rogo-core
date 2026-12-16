// The run audit's review-thread checks (`audit@5`, design-review-convergence 8.9) over the review
// fixture run (`review-threads-view.ts`): a thread owed the doer's reply at seal is a finding on
// the gate's producer, an escalated thread one on its reviewer, and `run.review_threads@1` keeps a
// row per thread, question and thread-less follow-up with the run's counts — threads per state,
// unanswered, merged duplicates, escalations, cycles per thread, Q&A rounds, follow-ups per
// decision. A record made before the threads part is not applicable, never a zero.

import { describe, expect, it } from 'vitest';

import { runReviewThreads } from '../../../src/run-insights/core/run-audit/checks/run-review-threads.js';
import { threadsEscalated } from '../../../src/run-insights/core/run-audit/checks/threads-escalated.js';
import { threadsUnanswered } from '../../../src/run-insights/core/run-audit/checks/threads-unanswered.js';
import { reviewThreadsView } from '../../fixtures/run-records/review-threads-view.js';
import { viewOf } from '../../fixtures/run-records/views.js';

describe('threads.unanswered@1', () => {
  it('finds the threads still owed the doer’s reply at seal, on the gate’s producer', () => {
    const result = threadsUnanswered.run(reviewThreadsView());
    expect(result.status).toBe('fail');
    expect(result.metrics).toEqual({ threads: 4, unanswered: 1, blocking: 0 });
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'thread_unanswered',
        severity: 'minor',
        step: 'solution_architect',
        key: 'default-cr-5/T3',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('T3 at default-cr-5');
  });

  it('passes when every thread was answered, and is not applicable without threads', () => {
    const answered = reviewThreadsView();
    const threads = (answered.reviews?.threads ?? []).filter((t) => t['threadId'] !== 'T3');
    expect(threadsUnanswered.run({ ...answered, reviews: { threads, followUps: [] } }).status).toBe(
      'pass',
    );
    expect(threadsUnanswered.run(viewOf()).status).toBe('not_applicable');
    expect(threadsUnanswered.run(viewOf({ reviews: { threads: [], followUps: [] } })).status).toBe(
      'not_applicable',
    );
  });
});

describe('threads.escalated@1', () => {
  it('finds each thread that went to a person, on the reviewer that kept it open', () => {
    const result = threadsEscalated.run(reviewThreadsView());
    expect(result.status).toBe('fail');
    expect(result.metrics).toEqual({ threads: 4, escalated: 1 });
    expect(result.findings).toEqual([
      expect.objectContaining({
        category: 'thread_escalated',
        target: 'target_documents',
        step: 'design_review_l1',
        key: 'default-cr-5/T2',
      }),
    ]);
    expect(result.findings[0]?.title).toContain('after 2 disagree replies (chk.retry#2)');
    expect(threadsEscalated.run(viewOf()).status).toBe('not_applicable');
  });
});

describe('run.review_threads@1', () => {
  it('counts threads per state, merges, escalations, cycles, Q&A rounds and follow-ups', () => {
    const result = runReviewThreads.run(reviewThreadsView());
    expect(result.status).toBe('pass');
    expect(result.findings).toEqual([]);
    expect(result.metrics).toEqual({
      rows: 7,
      threads: 4,
      open: 1,
      replied: 0,
      resolved: 1,
      still_open: 0,
      escalated: 1,
      deferred: 1,
      unanswered: 1,
      offList: 2,
      merged: 1,
      maxCycles: 3,
      questions: 2,
      answeredQuestions: 1,
      qaRounds: 1,
      followUps: 2,
      followUpsPending: 0,
      followUpsAccepted: 1,
      followUpsDeclined: 1,
      recorded: 1,
    });
  });

  it('keeps a row per thread, question and thread-less follow-up', () => {
    const rows = runReviewThreads.run(reviewThreadsView()).rows ?? [];
    const threads = rows.filter((r) => r['kind'] === 'thread');
    expect(
      threads.map((r) => [r['ref'], r['state'], r['rounds'], r['merged'], r['followUp']]),
    ).toEqual([
      ['T1', 'resolved', 2, 1, null],
      ['T2', 'escalated', 3, 0, null],
      ['T3', 'open', 1, 0, null],
      ['T4', 'deferred', 1, 0, 'accepted'],
    ]);
    expect(threads[0]).toMatchObject({
      stepId: 'default-cr-5',
      producer: 'solution_architect',
      activityType: 'design_review_l1',
      obligationId: 'chk.retry#1',
      reviewers: 2,
      openedRound: 1,
      lastRound: 2,
      replies: 1,
      closes: 1,
    });
    expect(threads[1]).toMatchObject({
      disagreeRounds: 2,
      escalatedRound: 3,
      replies: 2,
      closes: 2,
    });

    // The panel member's question is its consolidator's, never counted.
    expect(
      rows
        .filter((r) => r['kind'] === 'question')
        .map((r) => [r['ref'], r['activityType'], r['cycle'], r['answered']]),
    ).toEqual([
      ['dr-ask#1/q1', 'design_review_l1', 2, true],
      ['dr-ask#1/q2', 'design_review_l1', 2, false],
    ]);
    expect(rows.filter((r) => r['kind'] === 'follow_up')).toEqual([
      expect.objectContaining({
        stepId: 'default-cr-9',
        ref: 'i2',
        state: 'declined',
        activityType: 'cr_reviewer',
        followUp: 'declined',
      }),
    ]);
  });

  it('marks a record made before the threads part as not recorded', () => {
    const result = runReviewThreads.run(viewOf());
    expect(result.metrics).toMatchObject({ threads: 0, recorded: 0, rows: 0 });
  });

  it('gives the same result twice on the same view', () => {
    const view = reviewThreadsView();
    for (const check of [threadsUnanswered, threadsEscalated, runReviewThreads]) {
      expect(check.run(view), check.id).toEqual(check.run(view));
    }
  });
});
