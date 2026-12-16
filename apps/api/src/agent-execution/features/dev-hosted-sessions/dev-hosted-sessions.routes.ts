// `POST /api/dev/hosted-sessions/park` — park a hosted session now (_plans/mvp-rework/
// 02-base-conversation.md, B2). A park otherwise needs 15 idle minutes or an api restart; a spec
// that proves what happens after one (the next message re-opens it, the page keeps following)
// asks for it here. Mounted outside production only, like the other dev routes: in production the
// route does not exist.
//
// Any key, a ticket's or a feature's: the session service's `hasSession`/`park` already take one,
// and park as an idle reclaim or a failed relay does — the provider transcript kept, the feature
// told. A key with no live session answers 404 (`park` alone would only log it).

import { type DevParkHostedSessionBody, devParkHostedSessionBodySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';

import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import { getAgentSessionService } from '../../core/ports/AgentSessionService.port.js';

export const devHostedSessionsRouter: ExpressRouter = Router();

devHostedSessionsRouter.post(
  '/park',
  validate({ body: devParkHostedSessionBodySchema }),
  async (req, res, next) => {
    try {
      const { key, reason } = req.body as DevParkHostedSessionBody;
      const sessions = getAgentSessionService();
      if (!sessions.hasSession(key)) throw notFound('Hosted session', key);
      await sessions.park(key, reason);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  },
);
