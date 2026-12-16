// Ask (_plans/intake-reruns-and-ask-about-intake.md, 4.4), mounted at `/api/assist`:
//
// - `POST /` `{ kind, subjectId?, customerId?, firstAsk? }` → 201 the conversation
//   (`ConversationView`): the person's open Ask on the start as it is, else a new one, its session
//   opened with every tool the person's grants offer; a `firstAsk` then delivered as their message.
//   400 BAD_START for a kind not registered or a subject it needs and was not given, 404 for a
//   subject that is not there (or not theirs to see), 403 when they may not open one, 422 NO_AGENT
//   when no assistant can hold a session for a new one, 422 NO_CUSTOMER for plain Ask with no
//   customer to run under, 409 PICK_CUSTOMER for plain Ask with several and none picked
//   (`details.customers`: `{ id, name }` each, what the opener's picker offers).
//
// Everything after the open is the base conversation's (`/api/conversations/:id/…`: messages, the
// transcript, an act's card, the close). A person's only: none declares `allowsSystems()`.

import { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';

import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getAskService } from '../../core/assist/AskService.js';
import { AskRefusedError } from '../../core/assist/errors.js';
import { ASK_KINDS, type AskStart } from '../../core/assist/starts.js';
import { ConversationRefusedError } from '../../core/ports/Conversations.port.js';

export const assistRouter: ExpressRouter = Router();

const openBodySchema = z.object({
  kind: z.enum(ASK_KINDS),
  subjectId: z.uuid().optional(),
  customerId: z.uuid().optional(),
  firstAsk: z.string().trim().min(1).max(20_000).optional(),
});

function personOf(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  }
  return actor.sub;
}

assistRouter.post('/', validate({ body: openBodySchema }), async (req, res) => {
  const by = personOf(req);
  const body = req.body as z.infer<typeof openBodySchema>;
  const start: AskStart = {
    kind: body.kind,
    ...(body.subjectId !== undefined && { subjectId: body.subjectId }),
    ...(body.customerId !== undefined && { customerId: body.customerId }),
    ...(body.firstAsk !== undefined && { firstAsk: body.firstAsk }),
  };
  try {
    const conversation = await getAskService().open(start, by);
    res.status(201).json({ data: conversation });
  } catch (error) {
    if (error instanceof AskRefusedError || error instanceof ConversationRefusedError) {
      throw new HttpError(error.status, error.code, error.message, error.details, {
        retriable: error.status === 503,
        cause: error,
      });
    }
    throw error;
  }
});
