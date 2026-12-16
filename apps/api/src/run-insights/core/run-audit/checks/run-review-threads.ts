// `run.review_threads@1` (`audit@5`, design-review-convergence 8.9): never fails. The review
// protocol's facts, one row each:
//
//   thread     every review thread: its gate step and id, the obligation it is about (null: off
//              the list), who opened it and how many reviewers raised it, its state at seal, the
//              same-round duplicates merged into it, the rounds it was spoken in (its cycles),
//              the doer's disagree replies, the round it escalated in, its replies and closes,
//              and its follow-up's decision when it was deferred
//   question   every question a gate's reviewer asked before its verdict (8.4): the gate step and
//              cycle, who asked, whether an answer run answered it
//   follow_up  every review follow-up no thread stands for (an out-of-scope finding at a gate that
//              does not cycle): its step, its finding id, its decision
//
// Its metrics are the run's counts: threads per state, unanswered (owed a reply at seal),
// merged duplicates, escalations, the most cycles a thread took, questions, answered questions
// and Q&A rounds, follow-ups per decision. Grafana counts threads by state and escalations across
// runs from the rows (`run_insights.v_review_threads`, `v_review_thread_stats`).

import type { CheckRow } from '../../run-analysis/checks/rule-check.js';
import type { AuditCheck } from './audit-check.js';
import {
  type FollowUpFacts,
  followUpKeyOf,
  followUpsOf,
  OWED_STATES,
  producersByStep,
  type QuestionFacts,
  qaRoundsOf,
  questionsOf,
  roundsOf,
  type ThreadFacts,
  threadsOf,
} from './review-reads.js';

const THREAD_STATES = ['open', 'replied', 'resolved', 'still_open', 'escalated', 'deferred'];
const REPLY_KINDS = new Set(['fixed', 'disagree', 'clarified']);
const CLOSE_KINDS = new Set(['resolved', 'still_open', 'continued']);

const EMPTY: CheckRow = {
  producer: null,
  activityType: null,
  obligationId: null,
  state: null,
  blocking: null,
  outOfScope: null,
  reviewers: null,
  merged: null,
  openedRound: null,
  lastRound: null,
  rounds: null,
  disagreeRounds: null,
  escalatedRound: null,
  replies: null,
  closes: null,
  cycle: null,
  answered: null,
  followUp: null,
};

function threadRow(
  thread: ThreadFacts,
  producer: string | null,
  followUp: FollowUpFacts | undefined,
): CheckRow {
  const rounds = roundsOf(thread);
  return {
    ...EMPTY,
    kind: 'thread',
    stepId: thread.stepId,
    ref: thread.threadId,
    producer,
    activityType: thread.openedBy,
    obligationId: thread.obligationId,
    state: thread.state,
    blocking: thread.blocking,
    outOfScope: thread.outOfScope,
    reviewers: new Set(thread.reviewers).size,
    merged: thread.messages.filter((m) => m.kind === 'merged').length,
    openedRound: thread.openedRound,
    lastRound: rounds.at(-1) ?? null,
    rounds: rounds.length,
    disagreeRounds: thread.disagreeRounds,
    escalatedRound: thread.escalatedRound,
    replies: thread.messages.filter((m) => m.kind !== null && REPLY_KINDS.has(m.kind)).length,
    closes: thread.messages.filter((m) => m.kind !== null && CLOSE_KINDS.has(m.kind)).length,
    followUp: followUp?.status ?? null,
  };
}

function questionRow(question: QuestionFacts, producer: string | null): CheckRow {
  return {
    ...EMPTY,
    kind: 'question',
    stepId: question.stepId,
    ref: `${question.attempt.key}/${question.questionId}`,
    producer,
    activityType: question.askedBy,
    cycle: question.cycle,
    answered: question.answered,
  };
}

function followUpRow(followUp: FollowUpFacts, producer: string | null): CheckRow {
  return {
    ...EMPTY,
    kind: 'follow_up',
    stepId: followUp.stepId ?? '',
    ref: followUp.ref ?? '',
    producer,
    activityType: followUp.proposedBy,
    state: followUp.status,
    outOfScope: true,
    followUp: followUp.status,
  };
}

export const runReviewThreads: AuditCheck = {
  id: 'run.review_threads@1',
  title: 'Review threads, questions and follow-ups: states, cycles, escalations',
  severity: 'advisory',
  run(view) {
    const threads = threadsOf(view);
    const followUps = followUpsOf(view) ?? [];
    const questions = questionsOf(view);
    const producers = producersByStep(threads ?? []);
    const byKey = new Map(followUps.map((f) => [followUpKeyOf(f.stepId, f.ref), f]));
    const threadKeys = new Set(
      (threads ?? []).map((thread) => followUpKeyOf(thread.stepId, thread.threadId)),
    );
    const rows: CheckRow[] = [
      ...(threads ?? []).map((thread) =>
        threadRow(
          thread,
          producers.get(thread.stepId) ?? null,
          byKey.get(followUpKeyOf(thread.stepId, thread.threadId)),
        ),
      ),
      ...questions.map((question) => questionRow(question, producers.get(question.stepId) ?? null)),
      ...followUps
        .filter((f) => !threadKeys.has(followUpKeyOf(f.stepId, f.ref)))
        .map((f) => followUpRow(f, f.stepId === null ? null : (producers.get(f.stepId) ?? null))),
    ];
    const all = threads ?? [];
    const metrics: Record<string, number> = {
      rows: rows.length,
      threads: all.length,
      ...Object.fromEntries(
        THREAD_STATES.map((state) => [state, all.filter((t) => t.state === state).length]),
      ),
      unanswered: all.filter((t) => OWED_STATES.has(t.state)).length,
      offList: all.filter((t) => t.obligationId === null).length,
      merged: all.reduce((n, t) => n + t.messages.filter((m) => m.kind === 'merged').length, 0),
      maxCycles: Math.max(0, ...all.map((t) => roundsOf(t).length)),
      questions: questions.length,
      answeredQuestions: questions.filter((q) => q.answered).length,
      qaRounds: qaRoundsOf(questions),
      followUps: followUps.length,
      followUpsPending: followUps.filter((f) => f.status === 'pending').length,
      followUpsAccepted: followUps.filter((f) => f.status === 'accepted').length,
      followUpsDeclined: followUps.filter((f) => f.status === 'declined').length,
      // 0 on a record made before the threads part, whose zeros are not a count.
      recorded: threads === null ? 0 : 1,
    };
    return { status: 'pass', findings: [], metrics, rows };
  },
};
