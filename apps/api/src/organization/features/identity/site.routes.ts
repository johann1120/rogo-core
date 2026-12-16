import { type Me, type SiteLastPlace, siteLastPlaceSchema } from '@rogo/site-api';
import { type Router as ExpressRouter, Router } from 'express';
import { SiteSettings } from '../../../platform/core/site-settings/SiteSettings.js';
import { siteCallerOf } from '../../../platform/features/middleware/site-caller.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { siteMe, sitePlaces } from '../../core/identity/site-me.js';
import { readGrants } from '../../core/ports/Grants.port.js';
import { getOrgDirectory } from '../../core/ports/OrgDirectory.port.js';
import { getPeopleStore } from '../../core/ports/PeopleStore.port.js';
import { getSiteStore } from '../../core/ports/SiteStore.port.js';

export const siteMeRouter: ExpressRouter = Router();

const settings = new SiteSettings();

function holds(places: Me['places'], { productId, projectId }: SiteLastPlace): boolean {
  const product = places.find((place) => place.productId === productId);
  if (!product) return false;
  return projectId === null || product.projects.some((project) => project.projectId === projectId);
}

siteMeRouter.get('/me', async (req, res) => {
  const caller = siteCallerOf(req);
  const view = await readGrants(caller.actor.sub);
  const [me, last] = await Promise.all([
    siteMe(caller, view, {
      directory: getOrgDirectory(),
      people: getPeopleStore(),
      sites: getSiteStore(),
    }),
    settings.lastPlace(caller.person.id, caller.site.customerId),
  ]);
  const data: Me = { ...me, lastPlace: last && holds(me.places, last) ? last : null };
  res.json({ data });
});

siteMeRouter.put('/me/last-place', validate({ body: siteLastPlaceSchema }), async (req, res) => {
  const caller = siteCallerOf(req);
  const place = req.body as SiteLastPlace;
  const view = await readGrants(caller.actor.sub);
  const places = await sitePlaces(view, caller.site.customerId, getOrgDirectory());
  if (!holds(places, place)) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  await settings.rememberPlace(caller.person.id, caller.site.customerId, place);
  res.status(204).end();
});
