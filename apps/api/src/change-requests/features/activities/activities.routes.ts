import { listQuerySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import { serialiseActivity, serialisePage } from '../../../shared/features/_shared/serialise.js';
import { getActivityCatalog } from '../../core/ports/ActivityCatalog.port.js';

export const activitiesRouter: ExpressRouter = Router();

activitiesRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getActivityCatalog().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  res.json(serialisePage(page, serialiseActivity));
});

activitiesRouter.get('/:activityType', async (req, res) => {
  const activityType = req.params.activityType;
  const activity = await getActivityCatalog().findByType(activityType);
  if (!activity) throw notFound('Activity', activityType);
  res.json({ data: serialiseActivity(activity) });
});
