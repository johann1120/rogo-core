// Phase 9 — minimal inbox surface (P9-D4). recipientUserId comes from the
// actor (req.actor: the token's subject, or the AUTH_BYPASS stub user). No create
// endpoint — notifications are produced server-side by the agents.

import { idParamSchema, notificationsQuerySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorId } from '../../../shared/core/domain/actor.js';
import { serialiseNotification as serialise } from '../../core/domain/notification.js';
import { getNotificationService } from '../../core/ports/NotificationService.port.js';
import { actorOf } from '../middleware/actor.js';
import { validate } from '../middleware/validate.js';

export const notificationsRouter: ExpressRouter = Router();

function userId(req: Request): string {
  return actorId(actorOf(req));
}

notificationsRouter.get('/', validate({ query: notificationsQuerySchema }), async (req, res) => {
  const { unreadOnly, limit } = req.query as unknown as {
    unreadOnly?: boolean;
    limit?: number;
  };
  const rows = await getNotificationService().listForUser(userId(req), {
    ...(unreadOnly !== undefined && { unreadOnly }),
    ...(limit !== undefined && { limit }),
  });
  res.json({ data: rows.map((n) => serialise(n)) });
});

notificationsRouter.get('/unread-count', async (req, res) => {
  const count = await getNotificationService().unreadCount(userId(req));
  res.json({ data: { count } });
});

// Phase 10 — mark every unread notification for the caller as read. Declared
// before `/:id/read` would be ambiguous, but Express matches the literal path
// first; kept here for grouping.
notificationsRouter.post('/read-all', async (req, res) => {
  const count = await getNotificationService().markAllRead(userId(req));
  res.json({ data: { count } });
});

notificationsRouter.post('/:id/read', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  await getNotificationService().markRead(id);
  res.status(204).send();
});
