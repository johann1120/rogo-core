import { randomUUID } from 'node:crypto';
import {
  type ForwardedAnswer,
  type ForwardedAnswered,
  type ForwardedQuestion,
  type ForwardedQuestionAdd,
  ForwardedQuestionRefused,
  validateForwardedAnswer,
  validateForwardedQuestion,
} from '../../../ports/ForwardedQuestions.port.js';
import type { IForwardedQuestionStore } from '../ForwardedQuestionStore.port.js';

export class FakeForwardedQuestionStore implements IForwardedQuestionStore {
  private readonly rows: ForwardedQuestion[] = [];
  private last = 0;

  constructor(
    private readonly customerOf: (workItemId: string) => string | null | Promise<string | null>,
  ) {}

  async add(input: ForwardedQuestionAdd): Promise<ForwardedQuestion> {
    const question = validateForwardedQuestion(input);
    if ((await this.customerOf(question.workItemId)) !== question.customerId)
      throw new ForwardedQuestionRefused('NOT_FOUND');
    this.last = Math.max(this.last + 1, Date.now());
    const added: ForwardedQuestion = {
      id: randomUUID(),
      workItemId: question.workItemId,
      customerId: question.customerId,
      text: question.text,
      why: question.why,
      choices: structuredClone([...question.choices]),
      forwardedBy: question.forwardedBy,
      forwardedAt: new Date(this.last),
      answer: null,
      answeredBy: null,
      answeredAt: null,
    };
    this.rows.push(added);
    return structuredClone(added);
  }

  ofWorkItem(customerId: string, workItemId: string): Promise<ForwardedQuestion[]> {
    return Promise.resolve(
      this.rows
        .filter((row) => row.customerId === customerId && row.workItemId === workItemId)
        .map((row) => structuredClone(row)),
    );
  }

  openOf(customerId: string, workItemIds: readonly string[]): Promise<ForwardedQuestion[]> {
    return Promise.resolve(
      this.rows
        .filter(
          (row) =>
            row.customerId === customerId &&
            row.answer === null &&
            workItemIds.includes(row.workItemId),
        )
        .map((row) => structuredClone(row)),
    );
  }

  async answer(
    customerId: string,
    id: string,
    answer: ForwardedAnswer,
    by: string,
  ): Promise<ForwardedAnswered> {
    await Promise.resolve();
    const row = this.rows.find((held) => held.id === id && held.customerId === customerId);
    if (!row) throw new ForwardedQuestionRefused('NOT_FOUND');
    if (row.answer !== null) return { question: structuredClone(row), changed: false };
    row.answer = validateForwardedAnswer(row, answer);
    row.answeredBy = by;
    row.answeredAt = new Date();
    return { question: structuredClone(row), changed: true };
  }
}
