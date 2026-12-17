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
import { PRODUCT_AREA_SYNC_DEPTH } from '../../../platform/core/domain/settings/product-subjects.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getSitePeople, SitePeopleError } from '../../core/identity/site-people.js';
import { AccessAllowListError } from '../../core/ports/AccessAllowList.port.js';
import { PeopleStoreError, type PersonGrant } from '../../core/ports/PeopleStore.port.js';
import { getSiteStore, type Site, SiteStoreError } from '../../core/ports/SiteStore.port.js';
import { storedOperator } from './operator.js';

export const sitesRouter: ExpressRouter = Router();

function changed(type: 'site.added' | 'site.removed', by: string, site: Site) {
  emitAudit({ type, subject: {}, payload: { by, siteId: site.id, customerId: site.customerId } });
}

sitesRouter.post('/', validate({ body: siteCreateBodySchema }), async (req, res) => {
  const by = storedOperator(req);
  let site: Site;
  try {
    site = await getSiteStore().add(req.body as SiteCreateBody);
  } catch (error) {
    if (!(error instanceof SiteStoreError)) throw error;
    if (error.code === 'UNKNOWN_CUSTOMER') throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    if (error.code === 'DUPLICATE_SITE')
      throw new HttpError(409, error.code, 'Already registered.');
    throw new HttpError(400, error.code, 'Invalid site.');
  }
  try {
    await getSettings().set(
      PRODUCT_AREA_SYNC_DEPTH.key,
      { level: 'customer', id: site.customerId },
      0,
      by,
    );
  } catch (error) {
    await getSiteStore().remove(site.id);
    throw error;
  }
  changed('site.added', by, site);
  res.status(201).json({ data: site });
});

sitesRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const by = storedOperator(req);
  const site = await getSiteStore().remove((req.params as { id: string }).id);
  if (!site) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  changed('site.removed', by, site);
  res.status(204).end();
});

function granted(type: 'grant.given' | 'grant.removed', by: string, grant: PersonGrant) {
  const { id, personId, role, place } = grant;
  if (role === 'admin' || place.kind === 'everything') return;
  emitAudit({
    type,
    subject: {},
    payload: { by, personId, grantId: id, role, placeKind: place.kind, placeId: place.id },
  });
}

function allowListRefusal(error: AccessAllowListError): HttpError {
  if (error.code === 'UNAVAILABLE')
    return new HttpError(
      503,
      'ALLOW_LIST_UNAVAILABLE',
      'The allow-list did not answer.',
      undefined,
      {
        retriable: true,
        cause: error,
      },
    );
  return new HttpError(502, 'ALLOW_LIST_REFUSED', 'The allow-list refused the change.', undefined, {
    cause: error,
  });
}

function sitePeopleRefusal(error: SitePeopleError): HttpError {
  if (error.code === 'NOT_FOUND') return new HttpError(404, 'NOT_FOUND', 'Not found.');
  if (error.code === 'EMAIL_TAKEN')
    return new HttpError(409, error.code, 'Another person has that email.');
  return new HttpError(400, error.code, 'Invalid person or place.');
}

function refusalOf(error: unknown): unknown {
  if (error instanceof AccessAllowListError) return allowListRefusal(error);
  if (error instanceof SitePeopleError) return sitePeopleRefusal(error);
  if (error instanceof PeopleStoreError)
    return new HttpError(400, error.code, 'Invalid person or grant.');
  return error;
}

async function done<T>(change: Promise<T>): Promise<T> {
  try {
    return await change;
  } catch (error) {
    throw refusalOf(error);
  }
}

sitesRouter.post(
  '/:id/people',
  validate({ params: idParamSchema, body: sitePersonInviteBodySchema }),
  async (req, res) => {
    const by = storedOperator(req);
    const siteId = (req.params as { id: string }).id;
    const invited = await done(
      getSitePeople().invite({ siteId, ...(req.body as SitePersonInviteBody) }),
    );
    if (invited.given) granted('grant.given', by, invited.grant);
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
    await done(
      getSitePeople().remove(id, personId, (grant) => {
        granted('grant.removed', by, grant);
      }),
    );
    res.status(204).end();
  },
);

sitesRouter.put(
  '/:id/people/:personId/email',
  validate({ params: sitePersonParamsSchema, body: sitePersonEmailBodySchema }),
  async (req, res) => {
    storedOperator(req);
    const { id, personId } = req.params as { id: string; personId: string };
    const person = await done(
      getSitePeople().changeEmail(id, personId, (req.body as SitePersonEmailBody).email),
    );
    res.json({ data: { id: person.id, name: person.name } });
  },
);
