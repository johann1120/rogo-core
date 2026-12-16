// The person's answers, worded for the model (_plans/mvp-rework/05-asking-the-person.md, "The
// route, end to end", step 7): the resumed session's first prompt, or — when the resume is refused
// and the run starts fresh — the `## Answers from the person` section of its prompt.

import type {
  PersonAskAnswer,
  PersonAskAnswerItem,
  PersonAskItem,
  PersonAskShownItem,
} from '@rogo/api-schemas';
import type { OwnerAnswerItem } from '../../../../agent-execution/core/ports/session-tools.js';

import type { PersonAskRow } from '../../ports/PersonAsks.port.js';

// The task's two fixed options, on the wire of a hosted session's question set.
export const TASK_DONE = 'done';
export const TASK_NOT_DONE = 'not_done';

function questionAnswerWords(
  item: Extract<PersonAskItem, { kind: 'question' }>,
  answer: PersonAskAnswer,
): string {
  if ('optionId' in answer) {
    const option = item.options.find((o) => o.id === answer.optionId);
    return `chose "${option?.label ?? answer.optionId}"`;
  }
  if ('text' in answer) return `answered in their own words: ${answer.text}`;
  if ('useRecommendation' in answer) {
    const recommended = item.options.find((o) => o.recommended === true);
    return `took your recommendation ("${recommended?.label ?? 'recommended'}")`;
  }
  return 'answered';
}

function taskAnswerWords(answer: PersonAskAnswer): string {
  if (!('done' in answer)) return 'answered';
  const note = answer.note === undefined || answer.note.trim() === '' ? '' : `: ${answer.note}`;
  return answer.done ? `did it${note}` : `could not do it${note}`;
}

function itemLine(
  shown: PersonAskShownItem,
  answer: PersonAskAnswer | undefined,
  n: number,
): string {
  const { item } = shown;
  const what = item.kind === 'question' ? `"${item.question}"` : `the task "${item.task}"`;
  let said = 'gave no answer';
  if (answer !== undefined) {
    said = item.kind === 'question' ? questionAnswerWords(item, answer) : taskAnswerWords(answer);
  }
  return `${String(n)}. On ${what} the person ${said}.`;
}

function linesOf(ask: Pick<PersonAskRow, 'items' | 'answers'>): string[] {
  const answers = new Map((ask.answers ?? []).map((a) => [a.itemId, a.answer]));
  return ask.items.map((shown, i) => itemLine(shown, answers.get(shown.item.id), i + 1));
}

// The resumed session's first prompt: it holds its own question, so the answers are enough.
export function renderAnswers(ask: Pick<PersonAskRow, 'items' | 'answers'>): string {
  return [
    'The person answered what you asked:',
    ...linesOf(ask),
    'Carry on with your task from where you are, taking the answers into account.',
  ].join('\n');
}

// A fresh start's section: every answered ask of the step key, in order.
export function answersSection(asks: readonly Pick<PersonAskRow, 'items' | 'answers'>[]): string {
  const answered = asks.filter((ask) => ask.answers !== null);
  if (answered.length === 0) return '';
  return [
    '## Answers from the person',
    '',
    'An earlier run of this step asked the person; the conversation could not be carried over to this run. What they answered:',
    '',
    ...answered.flatMap((ask) => linesOf(ask)),
  ].join('\n');
}

// Every answered ask of the change request, whichever step asked it (B-23): an answer is a fact
// about the change request, so every run's prompt carries it — a later step, a redo and a new run
// alike — each ask under the step that asked it, oldest first. Empty when nothing was answered.
export function crAnswersSection(
  asks: readonly Pick<PersonAskRow, 'activityType' | 'stepKey' | 'items' | 'answers'>[],
): string {
  const answered = asks.filter((ask) => ask.answers !== null);
  if (answered.length === 0) return '';
  return [
    '## What the person already answered',
    '',
    'Earlier in this change request a step asked the person. Their answers are settled: build on them, and never ask them again.',
    ...answered.flatMap((ask) => [
      '',
      `Asked at ${ask.activityType} (\`${ask.stepKey}\`):`,
      ...linesOf(ask),
    ]),
  ].join('\n');
}

// A hosted session's answers (`OwnerAnswerItem`, a task as a question with the fixed options
// `done` / `not_done`), as the ask keeps them. An item the session did not answer is left out.
export function answersFromOwner(
  items: readonly PersonAskShownItem[],
  owner: readonly OwnerAnswerItem[],
): PersonAskAnswerItem[] {
  return items.flatMap(({ item }): PersonAskAnswerItem[] => {
    const said = owner.find((a) => a.questionId === item.id);
    if (said === undefined) return [];
    const text = said.text?.trim() ?? '';
    if (item.kind === 'task') {
      if (said.optionId === TASK_NOT_DONE) {
        return [
          { itemId: item.id, answer: { done: false, note: text === '' ? 'not done' : text } },
        ];
      }
      return [{ itemId: item.id, answer: { done: true, ...(text !== '' && { note: text }) } }];
    }
    if (said.optionId !== undefined)
      return [{ itemId: item.id, answer: { optionId: said.optionId } }];
    if (text !== '') return [{ itemId: item.id, answer: { text } }];
    return [{ itemId: item.id, answer: { useRecommendation: true } }];
  });
}

// What is wrong with a person's answers to an ask, every problem at once; empty when every item
// is answered once and each answer fits its item.
export function answerProblems(
  items: readonly PersonAskShownItem[],
  answers: readonly PersonAskAnswerItem[],
): string[] {
  const problems: string[] = [];
  const byId = new Map(items.map(({ item }) => [item.id, item]));
  const seen = new Set<string>();
  for (const { itemId, answer } of answers) {
    const item = byId.get(itemId);
    if (item === undefined) {
      problems.push(`${itemId}: no such item`);
      continue;
    }
    if (seen.has(itemId)) problems.push(`${itemId}: answered twice`);
    seen.add(itemId);
    const problem = item.kind === 'question' ? questionProblem(item, answer) : taskProblem(answer);
    if (problem !== null) problems.push(`${itemId}: ${problem}`);
  }
  for (const id of byId.keys()) {
    if (!seen.has(id)) problems.push(`${id}: not answered`);
  }
  return problems;
}

function questionProblem(
  item: Extract<PersonAskItem, { kind: 'question' }>,
  answer: PersonAskAnswer,
): string | null {
  if ('done' in answer) return 'a question takes an option, your own words or the recommendation';
  if ('optionId' in answer && !item.options.some((o) => o.id === answer.optionId)) {
    return `no option ${answer.optionId}`;
  }
  return null;
}

function taskProblem(answer: PersonAskAnswer): string | null {
  return 'done' in answer ? null : 'a task takes done, or not done with a note';
}
