// What the owner wrote since a moment, in the words a headless rerun's first prompt carries
// (_plans/intake-reruns-and-ask-about-intake.md, 1.1): each message, comment, skip and answer the
// store kept after it, oldest first. A hosted session is told each write as it lands instead.

import { getIntakeStore } from './ports/IntakeStore.port.js';
import type { Intake, IntakeQuestion, QuestionAnswer } from './types.js';

// The time of the last submitted version: what "since your last submission" counts from. Null
// when nothing was submitted.
export async function lastSubmittedAt(
  intake: Pick<Intake, 'id' | 'submittedVersion'>,
): Promise<Date | null> {
  if (intake.submittedVersion === null) return null;
  const version = await getIntakeStore().proposalAt(intake.id, intake.submittedVersion);
  return version?.createdAt ?? null;
}

// The owner's writes from `since` on (every one when null), as lines; null when there are none. A
// write in the same millisecond counts: told twice is harmless, missed is not.
export async function writesSince(intakeId: string, since: Date | null): Promise<string | null> {
  const store = getIntakeStore();
  const after = (at: Date | null): boolean =>
    at !== null && (since === null || at.getTime() >= since.getTime());
  const allComments = await store.comments(intakeId);
  const allQuestions = await store.questions(intakeId);
  const comments = allComments.filter((c) => after(c.createdAt));
  const answers = allQuestions.filter((q) => after(q.answeredAt));
  const lines: { at: number; text: string }[] = [
    ...comments.map((c) => ({ at: c.createdAt.getTime(), text: commentLine(c) })),
    ...answers.map((q) => ({ at: q.answeredAt?.getTime() ?? 0, text: answerLine(q) })),
  ];
  if (lines.length === 0) return null;
  return lines
    .toSorted((a, b) => a.at - b.at)
    .map((line) => `- ${line.text}`)
    .join('\n');
}

function commentLine(comment: { anchor: string; text: string }): string {
  if (comment.anchor === 'message') return `"${comment.text}"`;
  if (comment.anchor === 'skip') return `Skipped the questions waiting: "${comment.text}"`;
  if (comment.anchor === 'shape') return `Decided the shape: ${comment.text} (D-shape)`;
  return `On ${comment.anchor}: "${comment.text}"`;
}

function answerLine(question: IntakeQuestion): string {
  return `Answered ${question.id} (${question.question}): ${answerWords(question, question.answer)}`;
}

function answerWords(question: IntakeQuestion, answer: QuestionAnswer | null): string {
  if (answer === null) return '(no answer)';
  if ('optionId' in answer) {
    return question.options.find((o) => o.id === answer.optionId)?.label ?? answer.optionId;
  }
  if ('text' in answer) return answer.text;
  return 'your recommendation';
}
