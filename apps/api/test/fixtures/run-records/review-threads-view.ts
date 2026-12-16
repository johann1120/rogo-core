// A run's review protocol (design-review-convergence 8.9), for the thread checks and the rebuild
// over a fixture record. The design gate (`default-cr-5`) cycled three rounds:
//
//   T1  chk.retry#1, blocking — design_review_l1's finding, the same concern from
//       design_review_ops merged into it, fixed in round 2, resolved (2 cycles, 1 merged)
//   T2  chk.retry#2, blocking — disagreed twice, still disputed: ESCALATED in round 3
//   T3  no obligation — a suggestion never answered: OPEN at seal (owed a reply)
//   T4  out of scope — DEFERRED, its follow-up accepted
//
// The final review (`default-cr-9`, a gate that does not cycle) deferred finding i2 with no
// thread: its follow-up declined. design_review_l1 asked two questions before its round-2 verdict;
// the answer run answered q1 only. A panel member's question is its consolidator's to ask, never
// counted.

import type { RecordView } from '../../../src/run-insights/core/run-analysis/checks/record-view.js';
import { attemptOf, viewOf } from './views.js';

type Row = Record<string, unknown>;

const GATE = 'default-cr-5';

function message(round: number, from: string, author: string, kind: string, text = kind): Row {
  return { round, from, author, kind, text };
}

function threadRow(over: Row & { threadId: string }): Row {
  return {
    id: `row-${over.threadId}`,
    changeRequestId: 'cr-1',
    stepId: GATE,
    obligationId: null,
    anchor: null,
    openedBy: { activityType: 'design_review_l1', memberKey: null },
    reviewers: [{ activityType: 'design_review_l1', memberKey: null }],
    openedCycle: 1,
    state: 'open',
    disagreeRounds: 0,
    blocking: false,
    outOfScope: false,
    escalatedCycle: null,
    messages: [],
    createdAt: '2026-10-05T10:10:00.000Z',
    updatedAt: '2026-10-05T11:00:00.000Z',
    ...over,
  };
}

export const REVIEW_THREADS: Row[] = [
  threadRow({
    threadId: 'T1',
    obligationId: 'chk.retry#1',
    state: 'resolved',
    blocking: true,
    reviewers: [
      { activityType: 'design_review_l1', memberKey: null },
      { activityType: 'design_review_ops', memberKey: null },
    ],
    messages: [
      message(1, 'reviewer', 'design_review_l1', 'finding', 'The retry has no ceiling.'),
      message(1, 'reviewer', 'design_review_ops', 'merged', 'Retries are unbounded.'),
      message(2, 'doer', 'solution_architect', 'fixed', 'Capped at 5.'),
      message(2, 'reviewer', 'design_review_l1', 'resolved', 'The cap holds.'),
    ],
  }),
  threadRow({
    threadId: 'T2',
    obligationId: 'chk.retry#2',
    state: 'escalated',
    blocking: true,
    disagreeRounds: 2,
    escalatedCycle: 3,
    messages: [
      message(1, 'reviewer', 'design_review_l1', 'finding'),
      message(2, 'doer', 'solution_architect', 'disagree'),
      message(2, 'reviewer', 'design_review_l1', 'still_open'),
      message(3, 'doer', 'solution_architect', 'disagree'),
      message(3, 'reviewer', 'design_review_l1', 'still_open'),
    ],
  }),
  threadRow({
    threadId: 'T3',
    openedCycle: 3,
    messages: [message(3, 'reviewer', 'design_review_l1', 'finding', 'Add a dashboard.')],
  }),
  threadRow({
    threadId: 'T4',
    state: 'deferred',
    outOfScope: true,
    messages: [message(1, 'reviewer', 'design_review_l1', 'finding', 'A budget per customer.')],
  }),
];

export const REVIEW_FOLLOW_UPS: Row[] = [
  {
    id: 'proposal-1',
    key: `review/cr-1/${GATE}/T4`,
    status: 'accepted',
    proposedBy: 'design_review_l1',
    changeRequestId: 'cr-1',
  },
  {
    id: 'proposal-2',
    key: 'review/cr-1/default-cr-9/i2',
    status: 'declined',
    proposedBy: 'cr_reviewer',
    changeRequestId: 'cr-1',
  },
];

export function reviewThreadsView(over: Partial<RecordView> = {}): RecordView {
  const asking = attemptOf(
    {
      activityType: 'design_review_l1',
      activityRecordId: 'dr-ask',
      stepKey: `${GATE}--design_review_l1/cycle-2`,
      outputData: {
        contractId: 'design_review@1',
        payload: {
          verdict: 'revise',
          questions: [
            { id: 'q1', text: 'Which queue carries the retries?', obligationIds: ['chk.retry#1'] },
            { id: 'q2', text: 'Who owns the cap?' },
          ],
        },
      },
    },
    20,
  );
  const member = attemptOf(
    {
      activityType: 'design_review_ops',
      activityRecordId: 'ops-member',
      stepKey: `${GATE}--design_review_ops~m1/cycle-2`,
      inputData: { panel: { role: 'member', key: 'm1' } },
      outputData: { payload: { questions: [{ id: 'q1', text: 'A member asks.' }] } },
    },
    21,
  );
  const answers = attemptOf(
    {
      activityType: 'answer_review_questions',
      activityRecordId: 'ans-1',
      stepKey: `${GATE}--answer_review_questions/cycle-2`,
      inputData: {
        stepKey: `${GATE}--answer_review_questions/cycle-2`,
        parameters: {
          doerActivityType: 'solution_architect',
          reviewQuestions: [
            {
              id: 'Q1',
              reviewer: 'design_review_l1',
              reviewerQuestionId: 'q1',
              recordId: 'dr-ask',
            },
            {
              id: 'Q2',
              reviewer: 'design_review_l1',
              reviewerQuestionId: 'q2',
              recordId: 'dr-ask',
            },
          ],
        },
      },
      outputData: { answers: [{ questionId: 'Q1', text: 'The outbox queue.' }] },
    },
    26,
  );
  return viewOf({
    attempts: [asking, member, answers],
    reviews: { threads: REVIEW_THREADS, followUps: REVIEW_FOLLOW_UPS },
    ...over,
  });
}
