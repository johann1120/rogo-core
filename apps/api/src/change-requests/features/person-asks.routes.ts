// A run's asks of the person (_plans/mvp-rework/05-asking-the-person.md, "API"):
//
//   GET  /api/change-requests/:id/asks                    every ask of the change request, oldest first
//   GET  /api/change-requests/:id/asks/:askId             one ask: its items and marks, its ticket's
//                                                         state, its answers, whether "Talk about it"
//                                                         can open
//   POST /api/change-requests/:id/asks/:askId/answers     {answers} → 202 {delivered}; every item
//                                                         answered and valid, else 422; the ticket not
//                                                         pending → 409; the chat mid-turn → 409
//
// Only a person answers: a System's call is refused, as rogo-cr's `answer_ask` refuses a System's.

import { type PersonAskAnswersBody, personAskAnswersBodySchema } from '@rogo/api-schemas';
import type { Request } from 'express';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';

import { actorOf } from '../../platform/features/middleware/actor.js';
import { validate } from '../../platform/features/middleware/validate.js';
import { HttpError } from '../../shared/features/_shared/httpErrors.js';
import {
  getPersonAskService,
  PersonAskRefusedError,
} from '../core/human-loop/asks/PersonAskService.js';
import { toHttpError } from './errors.js';

const idParamSchema = z.object({ id: z.uuid() });
const askParamSchema = z.object({ id: z.uuid(), askId: z.uuid() });

function personOf(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'PERSON_ONLY', "A person answers the agent's question");
  }
  return actor.sub;
}

function httpErrorOf(error: unknown): unknown {
  if (error instanceof PersonAskRefusedError) {
    return new HttpError(error.status, error.code, error.message, undefined, {
      retriable: error.code === 'CHAT_MID_TURN' || error.code === 'BEING_ANSWERED',
      cause: error,
    });
  }
  return toHttpError(error);
}

// Mounted at `/api/change-requests`.
export const personAsksRouter: ExpressRouter = Router();

personAsksRouter.get('/:id/asks', validate({ params: idParamSchema }), async (req, res, next) => {
  try {
    const { id } = req.params as { id: string };
    res.json({ data: await getPersonAskService().list(id) });
  } catch (error) {
    next(httpErrorOf(error));
  }
});

personAsksRouter.get(
  '/:id/asks/:askId',
  validate({ params: askParamSchema }),
  async (req, res, next) => {
    try {
      const { id, askId } = req.params as { id: string; askId: string };
      res.json({ data: await getPersonAskService().view(id, askId) });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);

personAsksRouter.post(
  '/:id/asks/:askId/answers',
  validate({ params: askParamSchema, body: personAskAnswersBodySchema }),
  async (req, res, next) => {
    try {
      const by = personOf(req);
      const { id, askId } = req.params as { id: string; askId: string };
      const body = req.body as PersonAskAnswersBody;
      const result = await getPersonAskService().answer({
        changeRequestId: id,
        askId,
        answers: body.answers,
        by,
      });
      res.status(202).json({ data: result });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);
