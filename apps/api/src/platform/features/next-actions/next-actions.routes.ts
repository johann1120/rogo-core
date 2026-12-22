// Next actions over HTTP (_docs/features/next-actions.md, _plans/next-actions.md 2.1): the one route
// the browser reads and acts through, as the signed-in person.
//
//   GET  /api/next-actions?type=&id=   the subject's offers (`NextActionsView`): none when it waits
//                                      on nothing or no such subject type is registered
//   POST /api/next-actions/act         `ActRequest`: one offered command on the version it was
//                                      offered on → `ActResult`, `done` or `refused` with the
//                                      current offers. A refusal is a 200 with its value: it is an
//                                      answer, not an error.
//
// A person's only: no route declares `allowsSystems()`, so the default deny refuses a System
// (an agent acts through the `act` tool and its approvals). People are not scoped to customers yet.

import {
  type ActRequest,
  type ActResult,
  actRequestSchema,
  type NextActionsView,
  subjectRefSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';

import { actorId, type PersonActor } from '../../../shared/core/domain/actor.js';
import { getNextActions } from '../../../shared/core/next-actions/service.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { actorOf } from '../middleware/actor.js';
import { validate } from '../middleware/validate.js';
import { viewerOf } from '../middleware/viewer.js';

export const nextActionsRouter: ExpressRouter = Router();

function personOf(req: Request): PersonActor {
  const actor = actorOf(req);
  if (actor.kind !== 'person')
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  return actor;
}

nextActionsRouter.get('/', validate({ query: subjectRefSchema }), async (req, res) => {
  personOf(req);
  const ref = subjectRefSchema.parse(req.query);
  const data: NextActionsView = await getNextActions().offers(ref);
  res.json({ data });
});

nextActionsRouter.post('/act', validate({ body: actRequestSchema }), async (req, res) => {
  const person = personOf(req);
  const request = req.body as ActRequest;
  const data: ActResult = await getNextActions().act(
    request,
    { kind: 'person', by: actorId(person) },
    { viewer: viewerOf(res) },
  );
  res.json({ data });
});
