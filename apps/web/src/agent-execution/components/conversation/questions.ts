// A question batch from the transcript as a `QuestionSet` shows it, and its answers as the api takes
// them (02-base-conversation U2; moved here from the CR step's panel so every chat shares them).

import type { Question, QuestionsItem, TimelineItem } from '../agent-session/projection';
import type {
  QuestionSetAnswer,
  QuestionSetMarks,
  QuestionSetQuestion,
} from '../interactive-session/QuestionSet';

export interface WireAnswer {
  questionId: string;
  optionId?: string;
  text?: string;
}

// Each batch's answers by question, as the log recorded them; a later answer to the same question
// wins.
export function batchAnswers(
  items: readonly TimelineItem[],
): ReadonlyMap<string, ReadonlyMap<string, WireAnswer>> {
  const batches = new Map<string, Map<string, WireAnswer>>();
  for (const item of items) {
    if (item.kind !== 'owner.answer') continue;
    const batch = batches.get(item.questionBatchId) ?? new Map<string, WireAnswer>();
    for (const answer of item.answers) batch.set(answer.questionId, answer);
    batches.set(item.questionBatchId, batch);
  }
  return batches;
}

// No answer row for a batch the thread shows as a question set: the set folds to its own answers.
export function withoutFoldedAnswers(items: readonly TimelineItem[]): readonly TimelineItem[] {
  const shown = new Set(items.flatMap((item) => (item.kind === 'questions' ? [item.refId] : [])));
  return items.filter((item) => !(item.kind === 'owner.answer' && shown.has(item.questionBatchId)));
}

// A question from the log as the set shows it: its context is why it matters, and its suggested
// option is the recommended one. A run's ask (05) carries a task's steps and the judge's marks.
export function questionOf(q: Question, answer: WireAnswer | undefined): QuestionSetQuestion {
  return {
    id: q.id,
    question: q.question,
    ...askItemOf(q),
    ...(q.context !== undefined && { why: q.context }),
    location: q.location ?? null,
    options: (q.options ?? []).map((o) => ({
      id: o.id,
      label: o.label,
      detail: o.detail ?? '',
      ...(o.id === q.suggested && { recommended: true }),
    })),
    answer:
      answer === undefined
        ? null
        : {
            ...(answer.optionId !== undefined && { optionId: answer.optionId }),
            ...(answer.text !== undefined && { text: answer.text }),
          },
  };
}

// A task's fields and the judge's marks, as the set shows them.
function askItemOf(q: Question): Pick<QuestionSetQuestion, 'kind' | 'steps' | 'expect' | 'marks'> {
  const marks: QuestionSetMarks = {
    ...(q.mark === 'not_checked' && { notChecked: true }),
    ...(q.mark === 'overruled' && {
      overruled: { judge: q.judgeReason ?? '', reply: q.reply ?? '' },
    }),
  };
  return {
    ...(q.kind !== undefined && { kind: q.kind }),
    ...(q.steps !== undefined && { steps: q.steps }),
    ...(q.expect !== undefined && { expect: q.expect }),
    ...(Object.keys(marks).length > 0 && { marks }),
  };
}

// The set's answers as the api takes them: the recommendation is the question's suggested option.
// A task's option carries its note beside it (05).
export function wireAnswers(
  batch: QuestionsItem,
  answers: readonly QuestionSetAnswer[],
): WireAnswer[] {
  return answers.flatMap((answer): WireAnswer[] => {
    if (answer.optionId !== undefined) {
      return [
        {
          questionId: answer.questionId,
          optionId: answer.optionId,
          ...(answer.text !== undefined && { text: answer.text }),
        },
      ];
    }
    if (answer.text !== undefined) return [{ questionId: answer.questionId, text: answer.text }];
    const suggested = batch.questions.find((q) => q.id === answer.questionId)?.suggested;
    return suggested === undefined ? [] : [{ questionId: answer.questionId, optionId: suggested }];
  });
}
