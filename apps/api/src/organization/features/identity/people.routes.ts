import {
  type GrantCreateBody,
  grantCreateBodySchema,
  idParamSchema,
  type PersonCreateBody,
  personCreateBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  getPeopleStore,
  PeopleStoreError,
  type PersonGrant,
} from '../../core/ports/PeopleStore.port.js';
import { storedOperator } from './operator.js';

export const peopleRouter: ExpressRouter = Router();

function changed(type: 'grant.given' | 'grant.removed', by: string, grant: PersonGrant) {
  const { id, personId, role, place } = grant;
  if (role === 'admin') throw new PeopleStoreError('INVALID_GRANT');
  const payload = {
    by,
    personId,
    grantId: id,
    role,
    placeKind: place.kind,
    ...(place.kind !== 'everything' && { placeId: place.id }),
  };
  emitAudit({ type, subject: {}, payload });
}
async function saved<T>(change: Promise<T>): Promise<T> {
  try {
    return await change;
  } catch (error) {
    if (!(error instanceof PeopleStoreError)) throw error;
    if (error.code === 'UNKNOWN_PERSON') throw new HttpError(404, 'NOT_FOUND', 'Not found.');
    if (error.code.startsWith('DUPLICATE'))
      throw new HttpError(409, error.code, 'Already registered.');
    throw new HttpError(400, error.code, 'Invalid person or grant.');
  }
}

export async function registerPerson(body: PersonCreateBody) {
  const { id, name } = await saved(getPeopleStore().create(body));
  return { id, name };
}
export async function giveGrant(personId: string, { role, place }: GrantCreateBody, by: string) {
  const grant = await saved(getPeopleStore().give(personId, role, place));
  changed('grant.given', by, grant);
  return grant;
}
export async function removeGrant(grantId: string, by: string) {
  const grant = await saved(getPeopleStore().remove(grantId));
  if (!grant) throw new HttpError(404, 'NOT_FOUND', 'Not found.');
  changed('grant.removed', by, grant);
  return grant;
}

peopleRouter.post('/', validate({ body: personCreateBodySchema }), async (req, res) => {
  storedOperator(req);
  res.status(201).json({ data: await registerPerson(req.body as PersonCreateBody) });
});
peopleRouter.post(
  '/:id/grants',
  validate({ params: idParamSchema, body: grantCreateBodySchema }),
  async (req, res) => {
    const by = storedOperator(req);
    const { id } = req.params as { id: string };
    res.status(201).json({ data: await giveGrant(id, req.body as GrantCreateBody, by) });
  },
);
peopleRouter.delete('/grants/:id', validate({ params: idParamSchema }), async (req, res) => {
  const by = storedOperator(req);
  await removeGrant((req.params as { id: string }).id, by);
  res.status(204).end();
});
