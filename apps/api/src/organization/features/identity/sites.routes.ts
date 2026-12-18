import {
  idParamSchema,
  type SiteCreateBody,
  type SitePersonEmailBody,
  type SitePersonInviteBody,
  siteCreateBodySchema,
  sitePersonEmailBodySchema,
  sitePersonInviteBodySchema,
  sitePersonParamsSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import {
  changeSitePersonEmail,
  inviteSitePerson,
  registerSite,
  removeSite,
  removeSitePerson,
} from '../../core/identity/site-administration.js';
import { storedOperator } from './operator.js';
import { siteAdmin } from './site-refusals.js';

export const sitesRouter: ExpressRouter = Router();

sitesRouter.post('/', validate({ body: siteCreateBodySchema }), async (req, res) => {
  const site = await siteAdmin(registerSite(req.body as SiteCreateBody, storedOperator(req)));
  res.status(201).json({ data: site });
});

sitesRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  await siteAdmin(removeSite((req.params as { id: string }).id, storedOperator(req)));
  res.status(204).end();
});

sitesRouter.post(
  '/:id/people',
  validate({ params: idParamSchema, body: sitePersonInviteBodySchema }),
  async (req, res) => {
    const by = storedOperator(req);
    const siteId = (req.params as { id: string }).id;
    const invited = await siteAdmin(
      inviteSitePerson({ siteId, ...(req.body as SitePersonInviteBody) }, by),
    );
    res.status(invited.given ? 201 : 200).json({
      data: { personId: invited.person.id, grantId: invited.grant.id, link: invited.link },
    });
  },
);

sitesRouter.delete(
  '/:id/people/:personId',
  validate({ params: sitePersonParamsSchema }),
  async (req, res) => {
    const by = storedOperator(req);
    const { id, personId } = req.params as { id: string; personId: string };
    await siteAdmin(removeSitePerson(id, personId, by));
    res.status(204).end();
  },
);

sitesRouter.put(
  '/:id/people/:personId/email',
  validate({ params: sitePersonParamsSchema, body: sitePersonEmailBodySchema }),
  async (req, res) => {
    storedOperator(req);
    const { id, personId } = req.params as { id: string; personId: string };
    const person = await siteAdmin(
      changeSitePersonEmail(id, personId, (req.body as SitePersonEmailBody).email),
    );
    res.json({ data: { id: person.id, name: person.name } });
  },
);
