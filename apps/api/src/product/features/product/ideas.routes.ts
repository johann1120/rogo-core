import { areaAlignmentFields } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getIdeaService } from '../../core/ideas/IdeaService.js';
import { productReply } from './http-errors.js';
import { customerQuery, person, versionFields, writeFields } from './request.js';

const idParams = z.object({ id: z.uuid() });
const title = z.string().trim().min(1).max(255);
const createBody = z.object({ ...writeFields, projectId: z.uuid(), title });
const editBody = z.object({
  ...versionFields,
  title: title.optional(),
  projectId: z.uuid().optional(),
});
const commandBody = z.object(versionFields);
const convertBody = commandBody.extend({
  parentId: z.uuid().nullable().default(null),
  ...areaAlignmentFields,
});
const listQuery = customerQuery.extend({
  projectId: z.uuid().optional(),
  productId: z.uuid().optional(),
  includeConverted: z.enum(['true', 'false']).optional(),
});
export const ideasRouter: ExpressRouter = Router();
ideasRouter.get('/ideas', validate({ query: listQuery }), async (req, res) => {
  person(req);
  const input = listQuery.parse(req.query);
  const { customerId, includeConverted } = input;
  res.json({
    data: await productReply(() =>
      getIdeaService().list(customerId, viewerOf(res), {
        ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
        ...(input.productId === undefined ? {} : { productId: input.productId }),
        includeConverted: includeConverted === 'true',
      }),
    ),
  });
});
ideasRouter.get(
  '/ideas/:id',
  validate({ query: customerQuery, params: idParams }),
  async (req, res) => {
    person(req);
    const { customerId } = customerQuery.parse(req.query);
    const { id } = idParams.parse(req.params);
    res.json({ data: await productReply(() => getIdeaService().get(customerId, id)) });
  },
);
ideasRouter.post('/ideas', validate({ body: createBody }), async (req, res) => {
  const by = person(req);
  const input = createBody.parse(req.body);
  res.status(201).json({
    data: await productReply(() => getIdeaService().create({ ...input, by }, viewerOf(res))),
  });
});
ideasRouter.patch(
  '/ideas/:id',
  validate({ body: editBody, params: idParams }),
  async (req, res) => {
    const by = person(req);
    const input = editBody.parse(req.body);
    const { id } = idParams.parse(req.params);
    res.json({
      data: await productReply(() =>
        getIdeaService().update(
          {
            customerId: input.customerId,
            opId: input.opId,
            baseVersion: input.baseVersion,
            id,
            by,
            ...(input.title === undefined ? {} : { title: input.title }),
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          },
          viewerOf(res),
        ),
      ),
    });
  },
);
ideasRouter.delete(
  '/ideas/:id',
  validate({ body: commandBody, params: idParams }),
  async (req, res) => {
    const by = person(req);
    const input = commandBody.parse(req.body);
    const { id } = idParams.parse(req.params);
    res.json({
      data: await productReply(() => getIdeaService().delete({ ...input, id, by }, viewerOf(res))),
    });
  },
);
ideasRouter.post(
  '/ideas/:id/convert',
  validate({ body: convertBody, params: idParams }),
  async (req, res) => {
    const by = person(req);
    const input = convertBody.parse(req.body);
    const { id } = idParams.parse(req.params);
    res
      .status(201)
      .json({ data: await productReply(() => getIdeaService().convert({ ...input, id, by })) });
  },
);
