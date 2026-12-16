// What the review-thread checks read off a RecordView (design-review-convergence 8.9): the CR's
// threads and follow-ups from the `review_threads` part (the threads as their reviewer records
// hold them, _plans/activity-data-model.md 5.2), and its Q&A rounds from the attempts —
// the questions a gate's reviewers asked (their payload's `questions`, hoisted beside it as
// `outputData.questions`) and the bounded answer runs that answered them
// (`answer_review_questions`, under the askers' gate step and cycle: its parameters list each
// question as `Q<k>` with the asking record and the reviewer's own id, its payload answers by
// `Q<k>`). Questions and answers never become thread messages. Pure.

import { isPanelMember } from '../../../../change-requests/core/domain/activity-panel.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import {
  activityRuns,
  allowed,
  childOf,
  childrenOf,
  numberOf,
  payloadOf,
  type Row,
  textOf,
} from './reads.js';

export interface ThreadMessageFacts {
  round: number | null;
  from: string | null;
  author: string | null;
  kind: string | null;
}

export interface ThreadFacts {
  stepId: string;
  threadId: string;
  obligationId: string | null;
  state: string;
  openedBy: string | null;
  reviewers: string[];
  openedRound: number | null;
  disagreeRounds: number;
  blocking: boolean;
  outOfScope: boolean;
  escalatedRound: number | null;
  messages: ThreadMessageFacts[];
}

export interface FollowUpFacts {
  stepId: string | null;
  ref: string | null;
  status: string;
  proposedBy: string | null;
}

// The threads the record holds; null on a record made before the part.
export function threadsOf(view: RecordView): ThreadFacts[] | null {
  if (view.reviews === null) return null;
  return view.reviews.threads.flatMap((row): ThreadFacts[] => {
    const stepId = textOf(row, 'stepId');
    const threadId = textOf(row, 'threadId');
    const state = textOf(row, 'state');
    if (stepId === null || threadId === null || state === null) return [];
    const reviewers = childrenOf(row, 'reviewers').flatMap((ref) => {
      const type = textOf(ref, 'activityType');
      return type === null ? [] : [type];
    });
    return [
      {
        stepId,
        threadId,
        obligationId: textOf(row, 'obligationId'),
        state,
        openedBy: textOf(childOf(row, 'openedBy'), 'activityType'),
        reviewers,
        openedRound: numberOf(row, 'openedCycle'),
        disagreeRounds: numberOf(row, 'disagreeRounds') ?? 0,
        blocking: row['blocking'] === true,
        outOfScope: row['outOfScope'] === true,
        escalatedRound: numberOf(row, 'escalatedCycle'),
        messages: childrenOf(row, 'messages').map((message) => ({
          round: numberOf(message, 'round'),
          from: textOf(message, 'from'),
          author: textOf(message, 'author'),
          kind: textOf(message, 'kind'),
        })),
      },
    ];
  });
}

// `review/<crId>/<stepId>/<ref>` — the follow-up key's shape (`followUpKey`).
function keyParts(key: string | null): { stepId: string | null; ref: string | null } {
  const parts = key?.split('/') ?? [];
  if (parts.length < 4 || parts[0] !== 'review') return { stepId: null, ref: null };
  return { stepId: parts[2] ?? null, ref: parts.slice(3).join('/') || null };
}

export function followUpsOf(view: RecordView): FollowUpFacts[] | null {
  if (view.reviews === null) return null;
  return view.reviews.followUps.map((row) => ({
    ...keyParts(textOf(row, 'key')),
    status: textOf(row, 'status') ?? 'pending',
    proposedBy: textOf(row, 'proposedBy'),
  }));
}

export function followUpKeyOf(stepId: string | null, ref: string | null): string {
  return `${stepId ?? ''}\n${ref ?? ''}`;
}

// The threads that owe the doer's reply: raised and never answered, or kept open by its reviewer.
export const OWED_STATES: ReadonlySet<string> = new Set(['open', 'still_open']);

/** The rounds a thread was spoken in — its cycles. */
export function roundsOf(thread: ThreadFacts): number[] {
  const rounds = thread.messages.flatMap((m) => (m.round === null ? [] : [m.round]));
  return [...new Set(rounds)].toSorted((a, b) => a - b);
}

/** The gate's producer: the doer that replied on any of its threads. */
export function producersByStep(threads: readonly ThreadFacts[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const thread of threads) {
    if (out.has(thread.stepId)) continue;
    const reply = thread.messages.find((m) => m.from === 'doer' && m.author !== null);
    if (reply?.author !== null && reply?.author !== undefined) out.set(thread.stepId, reply.author);
  }
  return out;
}

// ── Q&A rounds (8.4) ────────────────────────────────────────────────────────────────────────

export const ANSWER_ACTIVITY_TYPE = 'answer_review_questions';

export interface QuestionFacts {
  // The asking attempt, its activity type and its gate step (`<gateStepId>` of its step key).
  attempt: AttemptView;
  askedBy: string;
  stepId: string;
  cycle: number | null;
  questionId: string;
  answered: boolean;
}

// `<gateStepId>--<type>/cycle-<n>` → its gate step and cycle; null for any other key.
export function gateKeyOf(
  stepKey: string | null,
  activityType: string,
): { stepId: string; cycle: number } | null {
  const match = stepKey === null ? null : /^([^/]+)\/cycle-(\d{1,6})$/.exec(stepKey);
  const stepId = match?.[1];
  const suffix = `--${activityType}`;
  if (!stepId?.endsWith(suffix)) return null;
  return { stepId: stepId.slice(0, -suffix.length), cycle: Number(match?.[2]) };
}

// A list in the payload (read through the contract reader: the contract's payload, a person's
// structured verdict, or an interactive session's submission), else the same key beside it — a
// hoist no part holds, so only a record written before the delivery layout can carry it.
function listOf(attempt: AttemptView, key: string): Row[] {
  const fromPayload = childrenOf(payloadOf(attempt), key);
  return fromPayload.length > 0 ? fromPayload : childrenOf(attempt.outputData, key);
}

// `<asking record id>\n<the reviewer's question id>` of every question an answer run answered.
function answeredKeys(view: RecordView): Set<string> {
  const out = new Set<string>();
  for (const run of activityRuns(view)) {
    if (run.activityType !== ANSWER_ACTIVITY_TYPE || !allowed(run.last)) continue;
    const answered = new Set(
      listOf(run.last, 'answers').flatMap((row) => {
        const id = textOf(row, 'questionId');
        return id === null || textOf(row, 'text') === null ? [] : [id];
      }),
    );
    const given = childrenOf(childOf(run.last.inputData, 'parameters'), 'reviewQuestions');
    for (const question of given) {
      const id = textOf(question, 'id');
      const recordId = textOf(question, 'recordId');
      const own = textOf(question, 'reviewerQuestionId');
      if (id !== null && recordId !== null && own !== null && answered.has(id)) {
        out.add(`${recordId}\n${own}`);
      }
    }
  }
  return out;
}

/** Every question a gate's reviewer asked (a panel member's left to its consolidator). */
export function questionsOf(view: RecordView): QuestionFacts[] {
  const answered = answeredKeys(view);
  return activityRuns(view).flatMap((run) => {
    const attempt = run.last;
    if (!allowed(attempt) || isPanelMember(attempt.inputData)) return [];
    const gate = gateKeyOf(attempt.stepKey, attempt.activityType);
    if (gate === null) return [];
    return listOf(attempt, 'questions').flatMap((row): QuestionFacts[] => {
      const questionId = textOf(row, 'id');
      if (questionId === null || textOf(row, 'text') === null) return [];
      return [
        {
          attempt,
          askedBy: attempt.activityType,
          stepId: gate.stepId,
          cycle: gate.cycle,
          questionId,
          answered: answered.has(`${attempt.activityRecordId}\n${questionId}`),
        },
      ];
    });
  });
}

/** The Q&A rounds: each gate step and cycle in which a reviewer asked. */
export function qaRoundsOf(questions: readonly QuestionFacts[]): number {
  return new Set(questions.map((q) => `${q.stepId}\n${String(q.cycle ?? 0)}`)).size;
}
