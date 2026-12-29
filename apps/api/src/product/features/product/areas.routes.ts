import { areaAlignBodySchema, areaCreateBodySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getAreaService } from '../../core/areas/AreaService.js';
import { getAreaSynchronizationService } from '../../core/areas/AreaSynchronizationService.js';
import { getSubjectService } from '../../core/subjects/SubjectService.js';
import { productReply } from './http-errors.js';
import { customerQuery, person, versionFields, writeFields } from './request.js';

const params = z.object({ id: z.uuid() });
const title = z.string().trim().min(1).max(255);
const rename = z.object({ ...versionFields, title });
const remove = z.object(versionFields);
export const areasRouter: ExpressRouter = Router();

export function areaSyncStatus(customerId: string, productId: string, viewer: Viewer) {
  return productReply(async () => {
    await getSubjectService().resolve(customerId, 'product', productId, viewer);
    return getAreaSynchronizationService().status(customerId, productId);
  });
}

areasRouter.get('/areas/:id', validate({ params, query: customerQuery }), async (req, res) => {
  person(req);
  const { id } = params.parse(req.params),
    { customerId } = customerQuery.parse(req.query);
  res.json({ data: await productReply(() => getAreaService().get(customerId, id)) });
});
areasRouter.patch('/areas/:id', validate({ params, body: rename }), async (req, res) => {
  const by = person(req);
  const input = rename.parse(req.body);
  const { id } = params.parse(req.params);
  res.json({
    data: await productReply(() => getAreaService().rename({ ...input, id, by })),
  });
});
areasRouter.delete('/areas/:id', validate({ params, body: remove }), async (req, res) => {
  const by = person(req);
  const input = remove.parse(req.body);
  const { id } = params.parse(req.params);
  res.json({
    data: await productReply(() => getAreaService().delete({ ...input, id, by }, viewerOf(res))),
  });
});

areasRouter.get(
  '/products/:id/areas',
  validate({ params, query: customerQuery }),
  async (req, res) => {
    person(req);
    const { id } = params.parse(req.params),
      { customerId } = customerQuery.parse(req.query);
    res.json({
      data: await productReply(() => getAreaService().list(customerId, id, viewerOf(res))),
    });
  },
);
areasRouter.post(
  '/products/:id/areas',
  validate({ params, body: areaCreateBodySchema }),
  async (req, res) => {
    const by = person(req),
      input = areaCreateBodySchema.parse(req.body),
      { id: productId } = params.parse(req.params);
    res.status(201).json({
      data: await productReply(() => getAreaService().create({ ...input, productId, by })),
    });
  },
);
const reparent = z.object({ ...versionFields, parentId: z.uuid().nullable() });
areasRouter.put('/areas/:id/parent', validate({ params, body: reparent }), async (req, res) => {
  const by = person(req),
    input = reparent.parse(req.body),
    { id } = params.parse(req.params);
  res.json({ data: await productReply(() => getAreaService().reparent({ ...input, id, by })) });
});
const archive = z.object({ ...versionFields, archived: z.boolean() });
areasRouter.put('/areas/:id/archive', validate({ params, body: archive }), async (req, res) => {
  const by = person(req),
    input = archive.parse(req.body),
    { id } = params.parse(req.params);
  res.json({ data: await productReply(() => getAreaService().archive({ ...input, id, by })) });
});
const repositories = z.object({ ...writeFields, repositoryIds: z.array(z.uuid()) });
areasRouter.put(
  '/products/:id/area-repositories',
  validate({ params, body: repositories }),
  async (req, res) => {
    const by = person(req),
      input = repositories.parse(req.body),
      { id: productId } = params.parse(req.params);
    res.json({
      data: await productReply(() => getAreaService().repositories({ ...input, productId, by })),
    });
  },
);
areasRouter.get(
  '/products/:id/area-sync',
  validate({ params, query: customerQuery }),
  async (req, res) => {
    person(req);
    const { id } = params.parse(req.params),
      { customerId } = customerQuery.parse(req.query);
    res.json({
      data: await areaSyncStatus(customerId, id, viewerOf(res)),
    });
  },
);

const choicesQuery = customerQuery.extend({ parentId: z.uuid().optional() });
const retryBody = z.object({ customerId: z.uuid(), opId: z.string().min(1).max(200) });
areasRouter.post(
  '/products/:id/area-sync/retry',
  validate({ params, body: retryBody }),
  async (req, res) => {
    person(req);
    const { id } = params.parse(req.params),
      input = retryBody.parse(req.body);
    res.json({
      data: await productReply(() =>
        getAreaSynchronizationService().retry(input.customerId, id, input.opId),
      ),
    });
  },
);
areasRouter.get(
  '/products/:id/area-options',
  validate({ params, query: choicesQuery }),
  async (req, res) => {
    person(req);
    const { id } = params.parse(req.params),
      input = choicesQuery.parse(req.query);
    res.json({
      data: await productReply(() =>
        getAreaSynchronizationService().choices(input.customerId, id, input.parentId ?? null),
      ),
    });
  },
);

const alignBody = areaAlignBodySchema;
areasRouter.put('/areas/:id/alignment', validate({ params, body: alignBody }), async (req, res) => {
  const by = person(req),
    input = alignBody.parse(req.body),
    { id } = params.parse(req.params);
  res.json({ data: await productReply(() => getAreaService().align({ ...input, id, by })) });
});
