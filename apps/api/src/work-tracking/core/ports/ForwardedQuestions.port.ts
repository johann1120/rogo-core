import { DomainError } from '../../../shared/core/domain/errors.js';

export interface ForwardedChoice {
  id: string;
  label: string;
  detail: string;
}

export type ForwardedAnswer = { choiceId: string } | { text: string };

export interface ForwardedQuestion {
  id: string;
  workItemId: string;
  customerId: string;
  text: string;
  why: string | null;
  choices: ForwardedChoice[];
  forwardedBy: string;
  forwardedAt: Date;
  answer: ForwardedAnswer | null;
  answeredBy: string | null;
  answeredAt: Date | null;
}

export interface ForwardedQuestionAdd {
  workItemId: string;
  customerId: string;
  text: string;
  why: string | null;
  choices: readonly ForwardedChoice[];
  forwardedBy: string;
}

export const FORWARDED_TEXT_MAX = 1000;
export const FORWARDED_WHY_MAX = 1000;
export const FORWARDED_CHOICES_MAX = 6;
export const FORWARDED_ANSWER_MAX = 4000;

export class ForwardedQuestionRefused extends DomainError {
  constructor(readonly code: 'NOT_FOUND' | 'INVALID_QUESTION' | 'INVALID_ANSWER') {
    super(code);
    this.name = 'ForwardedQuestionRefused';
  }
}

function validChoices(choices: readonly ForwardedChoice[]): boolean {
  const ids = new Set(choices.map((choice) => choice.id));
  return (
    choices.length <= FORWARDED_CHOICES_MAX &&
    choices.length !== 1 &&
    ids.size === choices.length &&
    choices.every((choice) => choice.id.trim() !== '' && choice.label.trim() !== '')
  );
}

export function validateForwardedQuestion(input: ForwardedQuestionAdd): ForwardedQuestionAdd {
  const text = input.text.trim();
  const why = input.why?.trim() ?? '';
  if (
    text === '' ||
    text.length > FORWARDED_TEXT_MAX ||
    why.length > FORWARDED_WHY_MAX ||
    input.forwardedBy.trim() === '' ||
    !validChoices(input.choices)
  )
    throw new ForwardedQuestionRefused('INVALID_QUESTION');
  return { ...input, text, why: why === '' ? null : why };
}

export function validateForwardedAnswer(
  question: Pick<ForwardedQuestion, 'choices'>,
  answer: ForwardedAnswer,
): ForwardedAnswer {
  if ('choiceId' in answer) {
    if (!question.choices.some((choice) => choice.id === answer.choiceId))
      throw new ForwardedQuestionRefused('INVALID_ANSWER');
    return { choiceId: answer.choiceId };
  }
  const text = answer.text.trim();
  if (text === '' || text.length > FORWARDED_ANSWER_MAX)
    throw new ForwardedQuestionRefused('INVALID_ANSWER');
  return { text };
}

export interface ForwardedAnswered {
  question: ForwardedQuestion;
  changed: boolean;
}

export interface ForwardedQuestionInput {
  text: string;
  why: string | null;
  choices: readonly ForwardedChoice[];
}

export interface ForwardedQuestions {
  forward(
    customerId: string,
    workItemId: string,
    input: ForwardedQuestionInput,
    by: string,
  ): Promise<ForwardedQuestion>;
  ofWorkItem(customerId: string, workItemId: string): Promise<ForwardedQuestion[]>;
  openOf(customerId: string, workItemIds: readonly string[]): Promise<ForwardedQuestion[]>;
  answer(
    customerId: string,
    id: string,
    answer: ForwardedAnswer,
    by: string,
  ): Promise<ForwardedAnswered>;
}

let impl: ForwardedQuestions | undefined;

export function registerForwardedQuestions(port: ForwardedQuestions): void {
  impl = port;
}

export function getForwardedQuestions(): ForwardedQuestions {
  if (!impl) throw new Error('ForwardedQuestions not wired');
  return impl;
}

export function resetForwardedQuestions(): void {
  impl = undefined;
}
