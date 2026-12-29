import { inFlightHistoryQuerySchema } from '@rogo/api-schemas';
// The Dashboard's routes (_plans/initiatives-and-epics/detailed-design-stage3.md,
// 6c and chunk 5), mounted at `/api/in-flight`. Reads only: every answer is
// the in-flight service's, composed from what the other features publish.
//
// - `GET /?customerId=&done=`: the view — every change request in flight for
//   the customer and every open intake; `done` adds what finished in the period
// - `GET /count?customerId=`: what waits for you and what is stuck, for the nav
// - `GET /areas?customerId=&repositoryId=&done=`: a repository's code map with
//   the open work touching each area
// - `GET /areas/answer?customerId=&repositoryId=&areaId=&done=`: what open work
//   touches an area and everything under it
// - `GET /areas/capability?customerId=&capabilityId=&done=`: the same question
//   asked of a capability, per member, in every repository (stage 4, 10)
// - `GET /areas/work-item/:id?customerId=`: what a work item's change requests
//   changed, per area; an Initiative's, over its Epics (R26)
//
// `customerId` is a filter, not access control, as on every route since stage 1.
// `productId` (_plans/customer-product-picker.md, Phase 5) narrows the view and
// the areas questions to one of the customer's products; `count` stays the
// customer's.

import {
  type InFlightAreaAnswerQuery,
  type InFlightAreasQuery,
  type InFlightCapabilityAnswerQuery,
  type InFlightQuery,
  idParamSchema,
  inFlightAreaAnswerQuerySchema,
  inFlightAreasQuerySchema,
  inFlightCapabilityAnswerQuerySchema,
  inFlightCountQuerySchema,
  inFlightQuerySchema,
  inFlightWorkItemAreasQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { LinkViewer } from '../../../shared/core/domain/link-viewer.js';
import { HttpError, notFound } from '../../../shared/features/_shared/httpErrors.js';
import { getInFlightService, InFlightNotFoundError } from '../../core/in-flight/InFlightService.js';

export const inFlightRouter: ExpressRouter = Router();

// The VS Code link on a ticket is per viewer.
function linkViewerOf(req: Request): LinkViewer {
  const actor = actorOf(req);
  return actor.kind === 'person' ? { userId: actor.sub } : null;
}

// An unknown repository or area is a 404; an area no longer in the code map
// says when the map was last read.
async function orNotFound<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof InFlightNotFoundError) {
      throw new HttpError(
        404,
        'NOT_FOUND',
        error.message,
        error.refreshedAt === null ? undefined : { refreshedAt: error.refreshedAt },
        { cause: error },
      );
    }
    throw error;
  }
}

inFlightRouter.get('/', validate({ query: inFlightQuerySchema }), async (req, res) => {
  const { customerId, productId, done } = req.query as unknown as InFlightQuery;
  res.json({
    data: await getInFlightService().view(
      customerId,
      done ?? null,
      linkViewerOf(req),
      viewerOf(res),
      productId ?? null,
    ),
  });
});

inFlightRouter.get(
  '/history',
  validate({ query: inFlightHistoryQuerySchema }),
  async (req, res) => {
    const { customerId, ...options } = inFlightHistoryQuerySchema.parse(req.query);
    res.json({ data: await getInFlightService().history(customerId, viewerOf(res), options) });
  },
);

inFlightRouter.get('/count', validate({ query: inFlightCountQuerySchema }), async (req, res) => {
  const { customerId } = req.query as unknown as { customerId: string };
  res.json({ data: await getInFlightService().count(customerId, viewerOf(res)) });
});

export function openWorkByArea(query: InFlightAreasQuery, viewer: Viewer) {
  const { customerId, productId, repositoryId, done } = query;
  return orNotFound(() =>
    getInFlightService().areas({ customerId, productId, repositoryId, done: done ?? null }, viewer),
  );
}

export function openWorkInArea(query: InFlightAreaAnswerQuery, viewer: Viewer) {
  const { customerId, productId, repositoryId, areaId, done } = query;
  return orNotFound(() =>
    getInFlightService().answer(
      { customerId, productId, repositoryId, areaId, done: done ?? null },
      viewer,
    ),
  );
}

export async function openWorkInCapability(query: InFlightCapabilityAnswerQuery, viewer: Viewer) {
  const { customerId, productId, capabilityId, done } = query;
  const answer = await getInFlightService().answerCapability(
    { customerId, productId, capabilityId, done: done ?? null },
    viewer,
  );
  if (answer === null) throw notFound('Capability', capabilityId);
  return answer;
}

export async function areasOfWorkItem(customerId: string, workItemId: string, viewer: Viewer) {
  const data = await getInFlightService().workItemAreas(customerId, workItemId, viewer);
  if (data === null) throw notFound('Work item', workItemId);
  return data;
}

inFlightRouter.get('/areas', validate({ query: inFlightAreasQuerySchema }), async (req, res) => {
  res.json({
    data: await openWorkByArea(req.query as unknown as InFlightAreasQuery, viewerOf(res)),
  });
});

inFlightRouter.get(
  '/areas/answer',
  validate({ query: inFlightAreaAnswerQuerySchema }),
  async (req, res) => {
    const query = req.query as unknown as InFlightAreaAnswerQuery;
    res.json({ data: await openWorkInArea(query, viewerOf(res)) });
  },
);

// The functional area question asked of a capability (stage 4, 10): per member, what open work
// touches it and everything under it, in every repository.
inFlightRouter.get(
  '/areas/capability',
  validate({ query: inFlightCapabilityAnswerQuerySchema }),
  async (req, res) => {
    const query = req.query as unknown as InFlightCapabilityAnswerQuery;
    res.json({ data: await openWorkInCapability(query, viewerOf(res)) });
  },
);

inFlightRouter.get(
  '/areas/work-item/:id',
  validate({ params: idParamSchema, query: inFlightWorkItemAreasQuerySchema }),
  async (req, res) => {
    const { id } = req.params as unknown as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    res.json({ data: await areasOfWorkItem(customerId, id, viewerOf(res)) });
  },
);
