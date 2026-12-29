// A person stepping into a running headless step (_plans/mvp-rework/04-join-any-session.md, "API"):
//
//   POST   /api/change-requests/:id/step-ins     {activityRecordId, mode}  → 202 {stepInId, conversationId}
//   GET    /api/change-requests/:id/step-ins     the change request's step-ins, oldest first
//   DELETE /api/step-ins/:id                     withdraw a pending one
//   POST   /api/step-ins/:id/carry-on            {message?}                → 202 the step-in
//   GET    /api/change-requests/:id/step-ins/offer/:recordId   what a person may do with the run
//   GET    /api/step-ins?open=true&mine=true     the caller's step-ins not yet over
//   POST   /api/step-ins/:id/notes               {text}  a copy's note to the run   → 202
//   POST   /api/step-ins/:id/close               the person is done with a copy
//
// Only a person steps in (`requestedBy` names a person): a System's call is refused. Who may step
// in is any person until 12 decides (the posture of the session join authorizer). A copy
// (`mode: 'copy'`) is a fork of the run's session in its own conversation (step 9).

import {
  carryOnBodySchema,
  type StepInWire,
  stepInListQuerySchema,
  stepInNoteBodySchema,
  stepInRequestBodySchema,
} from '@rogo/api-schemas';
import type { Request } from 'express';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';

import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import type { StepInRow } from '../../core/ports/StepIns.port.js';
import { getStepInService, StepInRefusedError } from '../../core/step-in/StepInService.js';
import { toHttpError } from '../errors.js';

const idParamSchema = z.object({ id: z.uuid() });

// The person asking; a System is refused.
function personOf(req: Request): string {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'PERSON_ONLY', 'Only a person can step into a run');
  }
  return actor.sub;
}

export function httpErrorOf(error: unknown): unknown {
  if (error instanceof StepInRefusedError) {
    return new HttpError(error.status, error.code, error.message, undefined, {
      retriable: error.code === 'NOT_PARKED_YET' || error.status === 503,
      cause: error,
    });
  }
  // A session-domain refusal passes through with its own code (a chat mid-turn, 07's `CHAT_MID_TURN`).
  if (error instanceof Error && 'code' in error && 'status' in error) {
    const { code, status } = error;
    if (typeof code === 'string' && typeof status === 'number') {
      return new HttpError(status, code, error.message, undefined, { cause: error });
    }
  }
  return toHttpError(error);
}

function iso(d: Date | null): string | null {
  return d === null ? null : d.toISOString();
}

export function stepInWire(row: StepInRow): StepInWire {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    activityRecordId: row.activityRecordId,
    stepKey: row.stepKey,
    phaseId: row.phaseId,
    mode: row.mode,
    requestedBy: row.requestedBy,
    conversationId: row.conversationId,
    outcome: row.outcome,
    requestedAt: row.requestedAt.toISOString(),
    stoppedAt: iso(row.stoppedAt),
    endedAt: iso(row.endedAt),
    stopWaitMs: row.stopWaitMs,
    carryOnMessage: row.carryOnMessage,
    carriedOnBy: row.carriedOnBy,
    carriedOnAt: iso(row.carriedOnAt),
    carryOnRecordId: row.carryOnRecordId,
    carryOnResumed: row.carryOnResumed,
  };
}

// Mounted at `/api/change-requests`.
export const changeRequestStepInsRouter: ExpressRouter = Router();

changeRequestStepInsRouter.post(
  '/:id/step-ins',
  validate({ params: idParamSchema, body: stepInRequestBodySchema }),
  async (req, res, next) => {
    try {
      const by = personOf(req);
      const { id } = req.params as { id: string };
      const body = req.body as z.infer<typeof stepInRequestBodySchema>;
      const result = await getStepInService().request(id, body, by);
      res.status(202).json({ data: result });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);

changeRequestStepInsRouter.get(
  '/:id/step-ins',
  validate({ params: idParamSchema }),
  async (req, res, next) => {
    try {
      const { id } = req.params as { id: string };
      const rows = await getStepInService().listForChangeRequest(id);
      res.json({ data: rows.map((row) => stepInWire(row)) });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);

changeRequestStepInsRouter.get(
  '/:id/step-ins/offer/:recordId',
  validate({ params: z.object({ id: z.uuid(), recordId: z.uuid() }) }),
  async (req, res, next) => {
    try {
      const { id, recordId } = req.params as { id: string; recordId: string };
      res.json({ data: await getStepInService().offerFor(id, recordId) });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);

// Mounted at `/api/step-ins`.
export const stepInsRouter: ExpressRouter = Router();

stepInsRouter.get('/', validate({ query: stepInListQuerySchema }), async (req, res, next) => {
  try {
    const by = personOf(req);
    const rows = await getStepInService().listOpenBy(by, viewerOf(res));
    res.json({ data: rows.map((row) => stepInWire(row)) });
  } catch (error) {
    next(httpErrorOf(error));
  }
});

stepInsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res, next) => {
  try {
    const by = personOf(req);
    const { id } = req.params as { id: string };
    const row = await getStepInService().withdraw(id, by);
    res.json({ data: stepInWire(row) });
  } catch (error) {
    next(httpErrorOf(error));
  }
});

stepInsRouter.post(
  '/:id/carry-on',
  validate({ params: idParamSchema, body: carryOnBodySchema }),
  async (req, res, next) => {
    try {
      const by = personOf(req);
      const { id } = req.params as { id: string };
      const body = req.body as z.infer<typeof carryOnBodySchema>;
      const row = await getStepInService().carryOn(
        id,
        body.message === undefined ? {} : { message: body.message },
        by,
      );
      res.status(202).json({ data: stepInWire(row) });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);

stepInsRouter.post(
  '/:id/notes',
  validate({ params: idParamSchema, body: stepInNoteBodySchema }),
  async (req, res, next) => {
    try {
      const by = personOf(req);
      const { id } = req.params as { id: string };
      const body = req.body as z.infer<typeof stepInNoteBodySchema>;
      const row = await getStepInService().note(id, body.text, by);
      res.status(202).json({ data: stepInWire(row) });
    } catch (error) {
      next(httpErrorOf(error));
    }
  },
);

stepInsRouter.post('/:id/close', validate({ params: idParamSchema }), async (req, res, next) => {
  try {
    const by = personOf(req);
    const { id } = req.params as { id: string };
    const row = await getStepInService().closeCopy(id, by);
    res.json({ data: stepInWire(row) });
  } catch (error) {
    next(httpErrorOf(error));
  }
});
