import {
  type CustomerReleaseMark,
  type CustomerReleaseRecord,
  customerReleaseMarkSchema,
  idParamSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { validate } from '../../platform/features/middleware/validate.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { HttpError } from '../../shared/features/_shared/httpErrors.js';
import {
  CustomerReleaseRefused,
  getCustomerReleases,
} from '../core/customer-releases/CustomerReleases.js';
import { OPERATOR_RELEASE_SOURCE } from '../core/customer-releases/sources.js';
import type { CustomerRelease } from '../core/ports/CustomerReleaseStore.port.js';

export const customerReleasesRouter: ExpressRouter = Router();

function recordOf(release: CustomerRelease): CustomerReleaseRecord {
  return { ...release, at: release.at.toISOString() };
}

customerReleasesRouter.get(
  '/:id/customer-releases',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const releases = await getCustomerReleases().ofRepository(id);
    res.json({ data: { releases: releases.map((release) => recordOf(release)) } });
  },
);

customerReleasesRouter.post(
  '/:id/customer-releases',
  validate({ params: idParamSchema, body: customerReleaseMarkSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { commit } = req.body as CustomerReleaseMark;
    try {
      const { release, repeated } = await getCustomerReleases().mark({
        repositoryId: id,
        commit,
        source: OPERATOR_RELEASE_SOURCE.id,
        by: actorId(actorOf(req)),
      });
      res.status(repeated ? 200 : 201).json({ data: recordOf(release) });
    } catch (error) {
      if (error instanceof CustomerReleaseRefused && error.reason === 'unknown_commit')
        throw new HttpError(
          422,
          'UNKNOWN_COMMIT',
          'The repository does not hold this commit.',
          undefined,
          { cause: error },
        );
      throw error;
    }
  },
);
