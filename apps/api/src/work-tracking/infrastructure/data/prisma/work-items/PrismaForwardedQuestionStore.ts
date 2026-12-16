import type { Prisma, PrismaClient } from '@prisma/client';
import {
  type ForwardedAnswer,
  type ForwardedAnswered,
  type ForwardedChoice,
  type ForwardedQuestion,
  type ForwardedQuestionAdd,
  ForwardedQuestionRefused,
  validateForwardedAnswer,
  validateForwardedQuestion,
} from '../../../../core/ports/ForwardedQuestions.port.js';
import type { IForwardedQuestionStore } from '../../../../core/work-items/ports/ForwardedQuestionStore.port.js';

type Row = Prisma.WorkItemForwardedQuestionGetPayload<object>;

function questionOf(row: Row): ForwardedQuestion {
  return {
    id: row.id,
    workItemId: row.workItemId,
    customerId: row.customerId,
    text: row.text,
    why: row.why,
    choices: row.choices as unknown as ForwardedChoice[],
    forwardedBy: row.forwardedBy,
    forwardedAt: row.forwardedAt,
    answer: row.answer === null ? null : (row.answer as ForwardedAnswer),
    answeredBy: row.answeredBy,
    answeredAt: row.answeredAt,
  };
}

const oldestFirst = [{ forwardedAt: 'asc' }, { id: 'asc' }] as const;

export class PrismaForwardedQuestionStore implements IForwardedQuestionStore {
  constructor(private readonly db: Pick<PrismaClient, 'workItemForwardedQuestion' | 'workItem'>) {}

  async add(input: ForwardedQuestionAdd): Promise<ForwardedQuestion> {
    const question = validateForwardedQuestion(input);
    const owner = await this.db.workItem.findUnique({
      where: { id: question.workItemId },
      select: { customerId: true },
    });
    if (owner?.customerId !== question.customerId) throw new ForwardedQuestionRefused('NOT_FOUND');
    const row = await this.db.workItemForwardedQuestion.create({
      data: {
        workItemId: question.workItemId,
        customerId: question.customerId,
        text: question.text,
        why: question.why,
        choices: question.choices as unknown as Prisma.InputJsonValue,
        forwardedBy: question.forwardedBy,
      },
    });
    return questionOf(row);
  }

  async ofWorkItem(customerId: string, workItemId: string): Promise<ForwardedQuestion[]> {
    const rows = await this.db.workItemForwardedQuestion.findMany({
      where: { customerId, workItemId },
      orderBy: [...oldestFirst],
    });
    return rows.map((row) => questionOf(row));
  }

  async openOf(customerId: string, workItemIds: readonly string[]): Promise<ForwardedQuestion[]> {
    if (workItemIds.length === 0) return [];
    const rows = await this.db.workItemForwardedQuestion.findMany({
      where: { customerId, workItemId: { in: [...workItemIds] }, answeredAt: null },
      orderBy: [...oldestFirst],
    });
    return rows.map((row) => questionOf(row));
  }

  private async held(customerId: string, id: string): Promise<ForwardedQuestion> {
    const row = await this.db.workItemForwardedQuestion.findFirst({ where: { id, customerId } });
    if (!row) throw new ForwardedQuestionRefused('NOT_FOUND');
    return questionOf(row);
  }

  async answer(
    customerId: string,
    id: string,
    answer: ForwardedAnswer,
    by: string,
  ): Promise<ForwardedAnswered> {
    const before = await this.held(customerId, id);
    if (before.answer !== null) return { question: before, changed: false };
    const given = validateForwardedAnswer(before, answer);
    const written = await this.db.workItemForwardedQuestion.updateMany({
      where: { id, customerId, answeredAt: null },
      data: { answer: given, answeredBy: by, answeredAt: new Date() },
    });
    return { question: await this.held(customerId, id), changed: written.count === 1 };
  }
}
