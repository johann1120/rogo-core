import type {
  ForwardedAnswer,
  ForwardedAnswered,
  ForwardedQuestion,
  ForwardedQuestionInput,
  ForwardedQuestions,
} from '../ports/ForwardedQuestions.port.js';
import type { IForwardedQuestionStore } from './ports/ForwardedQuestionStore.port.js';

interface Deps {
  store: () => IForwardedQuestionStore;
  changed: (customerId: string, workItemId: string) => Promise<void>;
}

export class WorkItemForwardedQuestions implements ForwardedQuestions {
  constructor(private readonly deps: Deps) {}

  async forward(
    customerId: string,
    workItemId: string,
    input: ForwardedQuestionInput,
    by: string,
  ): Promise<ForwardedQuestion> {
    const question = await this.deps.store().add({
      workItemId,
      customerId,
      text: input.text,
      why: input.why,
      choices: input.choices,
      forwardedBy: by,
    });
    await this.deps.changed(customerId, workItemId);
    return question;
  }

  ofWorkItem(customerId: string, workItemId: string): Promise<ForwardedQuestion[]> {
    return this.deps.store().ofWorkItem(customerId, workItemId);
  }

  openOf(customerId: string, workItemIds: readonly string[]): Promise<ForwardedQuestion[]> {
    return this.deps.store().openOf(customerId, workItemIds);
  }

  async answer(
    customerId: string,
    id: string,
    answer: ForwardedAnswer,
    by: string,
  ): Promise<ForwardedAnswered> {
    const answered = await this.deps.store().answer(customerId, id, answer, by);
    if (answered.changed) await this.deps.changed(customerId, answered.question.workItemId);
    return answered;
  }
}
