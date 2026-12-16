import {
  type ForwardedQuestionView,
  type ForwardQuestionBody,
  forwardQuestionBodySchema,
  idParamSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { actorId } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  type ForwardedQuestion,
  ForwardedQuestionRefused,
  getForwardedQuestions,
} from '../../core/ports/ForwardedQuestions.port.js';
import { getRecordedAuthors } from '../../core/ports/RecordedAuthors.port.js';
import { getWorkItemStore } from '../../core/work-items/ports/WorkItemStore.port.js';

export const forwardedQuestionsRouter: ExpressRouter = Router();

async function viewsOf(questions: readonly ForwardedQuestion[]): Promise<ForwardedQuestionView[]> {
  const author = await getRecordedAuthors().resolve(
    questions.map((question) => question.answeredBy),
    null,
  );
  return questions.map((question) => ({
    ...viewOf(question),
    answeredByName: question.answeredBy === null ? null : author(question.answeredBy).name,
  }));
}

function viewOf(question: ForwardedQuestion): Omit<ForwardedQuestionView, 'answeredByName'> {
  return {
    id: question.id,
    workItemId: question.workItemId,
    text: question.text,
    why: question.why,
    choices: question.choices,
    forwardedBy: question.forwardedBy,
    forwardedAt: question.forwardedAt.toISOString(),
    answer: question.answer,
    answeredBy: question.answeredBy,
    answeredAt: question.answeredAt?.toISOString() ?? null,
  };
}

async function customerOf(req: Request): Promise<{ id: string; customerId: string }> {
  const { id } = req.params as { id: string };
  const owner = await getWorkItemStore().ownerOf(id);
  if (owner === null) throw new HttpError(404, 'NOT_FOUND', `No work item ${id}`);
  return { id, customerId: owner.customerId };
}

forwardedQuestionsRouter.get(
  '/:id/forwarded-questions',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const { id, customerId } = await customerOf(req);
    const questions = await getForwardedQuestions().ofWorkItem(customerId, id);
    res.json({ data: await viewsOf(questions) });
  },
);

forwardedQuestionsRouter.post(
  '/:id/forwarded-questions',
  validate({ params: idParamSchema, body: forwardQuestionBodySchema }),
  async (req, res) => {
    const { id, customerId } = await customerOf(req);
    const body = req.body as ForwardQuestionBody;
    try {
      const question = await getForwardedQuestions().forward(
        customerId,
        id,
        { text: body.text, why: body.why ?? null, choices: body.choices },
        actorId(actorOf(req)),
      );
      const [view] = await viewsOf([question]);
      res.status(201).json({ data: view });
    } catch (error) {
      if (error instanceof ForwardedQuestionRefused)
        throw new HttpError(
          error.code === 'NOT_FOUND' ? 404 : 400,
          error.code,
          'The question was refused',
          undefined,
          { cause: error },
        );
      throw error;
    }
  },
);
