import {
  type ForwardedQuestionView,
  type ForwardQuestionBody,
  forwardQuestionBodySchema,
  idParamSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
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

async function customerOf(id: string): Promise<string> {
  const owner = await getWorkItemStore().ownerOf(id);
  if (owner === null) throw new HttpError(404, 'NOT_FOUND', `No work item ${id}`);
  return owner.customerId;
}

export async function forwardedQuestionsOf(id: string): Promise<ForwardedQuestionView[]> {
  return viewsOf(await getForwardedQuestions().ofWorkItem(await customerOf(id), id));
}

export async function forwardQuestion(
  id: string,
  body: ForwardQuestionBody,
  by: string,
): Promise<ForwardedQuestionView | undefined> {
  const customerId = await customerOf(id);
  try {
    const question = await getForwardedQuestions().forward(
      customerId,
      id,
      { text: body.text, why: body.why ?? null, choices: body.choices },
      by,
    );
    const [view] = await viewsOf([question]);
    return view;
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
}

forwardedQuestionsRouter.get(
  '/:id/forwarded-questions',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    res.json({ data: await forwardedQuestionsOf(id) });
  },
);

forwardedQuestionsRouter.post(
  '/:id/forwarded-questions',
  validate({ params: idParamSchema, body: forwardQuestionBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as ForwardQuestionBody;
    res.status(201).json({ data: await forwardQuestion(id, body, actorId(actorOf(req))) });
  },
);
