import { PREFERENCE_KEYS, preferenceKeySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import {
  getPersonPreferences,
  PreferenceMismatch,
} from '../../core/ports/PersonPreferences.port.js';
import { actorOf } from '../middleware/actor.js';

export const preferencesRouter: ExpressRouter = Router();
preferencesRouter.use((req, _res, next) => {
  if (actorOf(req).kind !== 'person')
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', 'A person is required');
  next();
});
preferencesRouter.get('/:key', async (req, res) => {
  const key = preferenceKeySchema.safeParse(req.params.key);
  if (!key.success) throw new HttpError(422, 'INVALID_PREFERENCE', 'Unknown preference key');
  const actor = actorOf(req);
  if (actor.kind !== 'person')
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', 'A person is required');
  res.json({ data: await getPersonPreferences().get(actor.sub, key.data) });
});
preferencesRouter.put('/:key', async (req, res) => {
  const key = preferenceKeySchema.safeParse(req.params.key);
  if (!key.success) throw new HttpError(422, 'INVALID_PREFERENCE', 'Unknown preference key');
  const body = z
    .object({
      opId: z.string().min(1).max(200),
      baseVersion: z.number().int().min(0),
      value: PREFERENCE_KEYS[key.data],
    })
    .safeParse(req.body);
  if (!body.success)
    throw new HttpError(422, 'INVALID_PREFERENCE', 'Invalid preference value', body.error.issues);
  const actor = actorOf(req);
  if (actor.kind !== 'person')
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', 'A person is required');
  try {
    res.json({
      data: await getPersonPreferences().put({ ...body.data, key: key.data, sub: actor.sub }),
    });
  } catch (error) {
    if (error instanceof PreferenceMismatch)
      throw new HttpError(409, error.code, error.message, undefined, { cause: error });
    throw error;
  }
});
