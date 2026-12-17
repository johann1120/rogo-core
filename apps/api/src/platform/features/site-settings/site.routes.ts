import {
  type SiteConversationSettings,
  siteConversationSettingsSchema,
  type WorkListSettings,
  workListSettingsSchema,
} from '@rogo/site-api';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { SiteSettings, type SiteSettingsPlace } from '../../core/site-settings/SiteSettings.js';
import { siteCallerOf } from '../middleware/site-caller.js';
import { sitePlaceOf } from '../middleware/site-decision.js';
import { validate } from '../middleware/validate.js';

export const siteSettingsRouter: ExpressRouter = Router();

const settings = new SiteSettings();
const WORK_LIST = '/products/:productId/me/settings/work-list';
const CONVERSATION = '/me/settings/conversation';

function placeOf(req: Request): SiteSettingsPlace {
  const place = sitePlaceOf(req);
  const projectId = place.named ? (place.projectIds?.at(0) ?? null) : null;
  return { productId: place.productId, projectId };
}

siteSettingsRouter.get(WORK_LIST, async (req, res) => {
  const data = await settings.workList(siteCallerOf(req).person.id, placeOf(req));
  res.json({ data });
});

siteSettingsRouter.put(WORK_LIST, validate({ body: workListSettingsSchema }), async (req, res) => {
  const data = await settings.saveWorkList(
    siteCallerOf(req).person.id,
    placeOf(req),
    req.body as WorkListSettings,
  );
  res.json({ data });
});

siteSettingsRouter.get(CONVERSATION, async (req, res) => {
  const caller = siteCallerOf(req);
  const data = await settings.conversation(caller.person.id, caller.site.customerId);
  res.json({ data });
});

siteSettingsRouter.put(
  CONVERSATION,
  validate({ body: siteConversationSettingsSchema }),
  async (req, res) => {
    const caller = siteCallerOf(req);
    const data = await settings.saveConversation(
      caller.person.id,
      caller.site.customerId,
      req.body as SiteConversationSettings,
    );
    res.json({ data });
  },
);
