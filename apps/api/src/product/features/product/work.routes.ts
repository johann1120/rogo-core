import { productWorkAreaSetBodySchema, productWorkCreateBodySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getProductWorkService } from '../../core/work/ProductWorkService.js';
import { productReply } from './http-errors.js';
import { person } from './request.js';

export const productWorkRouter: ExpressRouter = Router();
const productParams = z.object({ id: z.uuid() });
productWorkRouter.post(
  '/products/:id/work-items',
  validate({ params: productParams, body: productWorkCreateBodySchema }),
  async (req, res) => {
    const by = { kind: 'person' as const, sub: person(req) };
    const input = productWorkCreateBodySchema.parse(req.body);
    const { id: productId } = productParams.parse(req.params);
    res.status(201).json({
      data: await productReply(() =>
        getProductWorkService().create({ ...input, productId, by }, viewerOf(res)),
      ),
    });
  },
);
productWorkRouter.put(
  '/work-items/:workItemId/areas',
  validate({ params: z.object({ workItemId: z.uuid() }), body: productWorkAreaSetBodySchema }),
  async (req, res) => {
    const by = person(req),
      input = productWorkAreaSetBodySchema.parse(req.body);
    const workItemId = z.uuid().parse(req.params['workItemId']);
    res.json({
      data: await productReply(() =>
        getProductWorkService().move({ ...input, workItemId, by }, viewerOf(res)),
      ),
    });
  },
);
const fileChoices = z.object({ customerId: z.uuid(), areaIds: z.array(z.uuid()).default([]) });
productWorkRouter.post(
  '/products/:id/work-item-attachments',
  validate({ params: productParams, body: fileChoices }),
  async (req, res) => {
    person(req);
    const input = fileChoices.parse(req.body),
      { id } = productParams.parse(req.params);
    res.json({
      data: await productReply(() =>
        getProductWorkService().attachmentChoices(
          input.customerId,
          id,
          input.areaIds,
          viewerOf(res),
        ),
      ),
    });
  },
);
