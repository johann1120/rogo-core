import type {
  ForwardedAnswer,
  ForwardedAnswered,
  ForwardedQuestion,
  ForwardedQuestionAdd,
} from '../../ports/ForwardedQuestions.port.js';

export interface IForwardedQuestionStore {
  add(input: ForwardedQuestionAdd): Promise<ForwardedQuestion>;
  ofWorkItem(customerId: string, workItemId: string): Promise<ForwardedQuestion[]>;
  openOf(customerId: string, workItemIds: readonly string[]): Promise<ForwardedQuestion[]>;
  answer(
    customerId: string,
    id: string,
    answer: ForwardedAnswer,
    by: string,
  ): Promise<ForwardedAnswered>;
}

let store: IForwardedQuestionStore | undefined;

export function registerForwardedQuestionStore(impl: IForwardedQuestionStore): void {
  store = impl;
}

export function getForwardedQuestionStore(): IForwardedQuestionStore {
  if (!store) throw new Error('IForwardedQuestionStore not wired');
  return store;
}

export function resetForwardedQuestionStore(): void {
  store = undefined;
}
