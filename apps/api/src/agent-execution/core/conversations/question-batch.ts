// The question batches a transcript holds open (_plans/mvp-rework/02-base-conversation.md, A2): a
// pure fold of a transcript tail. Answers collect in the transcript and nowhere else: a batch is
// open from its `agent.questions` until every question id is covered by `owner.answer` rows, or
// the session re-emits it `answered` or `dismissed`. A park or a session's end does not close it:
// a parked partial answer waits for the rest.

import type { HeldMessage, QuestionBatch } from '../ports/Conversations.port.js';
import type { OwnerAnswerItem, SessionEvent } from '../ports/session-tools.js';

// A wire answer as the port's item: an absent field stays absent.
function itemOf(wire: {
  questionId: string;
  optionId?: string | undefined;
  text?: string | undefined;
}): OwnerAnswerItem {
  return {
    questionId: wire.questionId,
    ...(wire.optionId !== undefined && { optionId: wire.optionId }),
    ...(wire.text !== undefined && { text: wire.text }),
  };
}

function questionIdsOf(questions: readonly Record<string, unknown>[]): string[] {
  return questions
    .map((q) => (typeof q['id'] === 'string' ? q['id'] : null))
    .filter((id): id is string => id !== null);
}

interface Folding {
  questions: Record<string, unknown>[];
  // By question id: a later answer to one question replaces the earlier.
  answers: Map<string, OwnerAnswerItem>;
}

type QuestionsEvent = Extract<SessionEvent, { kind: 'agent.questions' }>;
type AnswerEvent = Extract<SessionEvent, { kind: 'owner.answer' }>;

function foldQuestions(
  batches: Map<string, Folding>,
  closed: Set<string>,
  event: QuestionsEvent,
): void {
  if (event.status === 'answered' || event.status === 'dismissed') {
    closed.add(event.refId);
    batches.delete(event.refId);
    return;
  }
  if (closed.has(event.refId)) return;
  const held = batches.get(event.refId);
  batches.set(event.refId, {
    questions: event.questions,
    answers: held?.answers ?? new Map<string, OwnerAnswerItem>(),
  });
}

function foldAnswer(batches: Map<string, Folding>, event: AnswerEvent): void {
  const batch = batches.get(event.questionBatchId);
  if (batch === undefined) return;
  for (const wire of event.answers) batch.answers.set(wire.questionId, itemOf(wire));
}

function stillOpen(refId: string, batch: Folding): QuestionBatch | null {
  const questionIds = questionIdsOf(batch.questions);
  const remaining = questionIds.filter((id) => !batch.answers.has(id));
  if (questionIds.length > 0 && remaining.length === 0) return null;
  return {
    refId,
    questions: batch.questions,
    questionIds,
    answers: [...batch.answers.values()],
    remaining,
  };
}

// Every batch still open at the end of the tail, oldest first.
export function openQuestionBatches(tail: readonly SessionEvent[]): QuestionBatch[] {
  const batches = new Map<string, Folding>();
  const closed = new Set<string>();
  for (const event of tail) {
    if (event.kind === 'agent.questions') foldQuestions(batches, closed, event);
    else if (event.kind === 'owner.answer') foldAnswer(batches, event);
  }
  return [...batches].flatMap(([refId, batch]) => stillOpen(refId, batch) ?? []);
}

// The batch a message typed now is held for: the newest open one, or null.
export function openQuestionBatch(tail: readonly SessionEvent[]): QuestionBatch | null {
  return openQuestionBatches(tail).at(-1) ?? null;
}

// The messages held for one batch, in the order they were typed.
export function heldMessagesFor(tail: readonly SessionEvent[], batchRefId: string): HeldMessage[] {
  return tail.flatMap((event) =>
    event.kind === 'owner.text' && event.held?.batchRefId === batchRefId
      ? [
          {
            text: event.text,
            by: event.by ?? '',
            ...(event.attachmentIds !== undefined && { attachmentIds: event.attachmentIds }),
            ...(event.clientId !== undefined && { localId: event.clientId }),
            ...(event.contextLabels !== undefined && { contextLabels: event.contextLabels }),
            ...(event.replyLength !== undefined && { replyLength: event.replyLength }),
          },
        ]
      : [],
  );
}

// The default first prompt when answers re-open a parked session: the questions with their answers
// as text (the web's `answersMessage`).
export function answersText(batch: QuestionBatch, answers: readonly OwnerAnswerItem[]): string {
  const lines = answers.flatMap((answer) => {
    const question = batch.questions.find((q) => q['id'] === answer.questionId);
    if (question === undefined) return [];
    const text =
      typeof question['question'] === 'string' ? question['question'] : answer.questionId;
    return [`${text} ${answerLabel(question, answer)}`];
  });
  return ['My answers to your questions:', ...lines.map((line) => `- ${line}`)].join('\n');
}

function answerLabel(question: Record<string, unknown>, answer: OwnerAnswerItem): string {
  if (answer.optionId !== undefined) {
    const options = Array.isArray(question['options']) ? (question['options'] as unknown[]) : [];
    const option = options.find(
      (o): o is { id: string; label?: unknown } =>
        typeof o === 'object' && o !== null && (o as { id?: unknown }).id === answer.optionId,
    );
    const label = typeof option?.label === 'string' ? option.label : answer.optionId;
    return answer.text === undefined ? label : `${label} (${answer.text})`;
  }
  return answer.text ?? '';
}
