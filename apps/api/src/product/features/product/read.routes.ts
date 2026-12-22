import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { getPersonPreferences } from '../../../platform/core/ports/PersonPreferences.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getProductReadService } from '../../core/subjects/ProductReadService.js';
import { productReply } from './http-errors.js';
import { customerQuery, person } from './request.js';

export const productReadRouter: ExpressRouter = Router();
productReadRouter.get(
  '/products/:id/work-area-options',
  validate({ params: z.object({ id: z.uuid() }), query: customerQuery }),
  async (req, res) => {
    person(req);
    const { customerId } = customerQuery.parse(req.query);
    const id = z.uuid().parse(req.params['id']);
    res.json({
      data: await productReply(() =>
        getProductReadService().workAreaOptions(customerId, id, viewerOf(res)),
      ),
    });
  },
);
productReadRouter.get(
  '/tree',
  validate({ query: customerQuery.extend({ productId: z.uuid() }) }),
  async (req, res) => {
    const by = person(req);
    const { customerId, productId } = req.query as { customerId: string; productId: string };
    const seen = await getPersonPreferences().get(by, 'product.seen');
    res.json({
      data: await productReply(() =>
        getProductReadService().tree(customerId, productId, viewerOf(res), seen.value),
      ),
    });
  },
);
productReadRouter.get(
  '/subjects/:kind/:id',
  validate({ query: customerQuery }),
  async (req, res) => {
    person(req);
    const { customerId } = req.query as { customerId: string };
    const { kind, id } = req.params as { kind: string; id: string };
    res.json({
      data: await productReply(() =>
        getProductReadService().subject(customerId, kind, id, viewerOf(res)),
      ),
    });
  },
);
productReadRouter.get('/destinations', validate({ query: customerQuery }), async (req, res) => {
  person(req);
  const { customerId } = customerQuery.parse(req.query);
  res.json({
    data: await productReply(() => getProductReadService().destinations(customerId, viewerOf(res))),
  });
});
const unstartedQuery = customerQuery.extend({
  productId: z.uuid().optional(),
  cursor: z.uuid().optional(),
  q: z.string().optional(),
  withoutChangeRequests: z.literal('true'),
});
productReadRouter.get('/work-items', validate({ query: unstartedQuery }), async (req, res) => {
  person(req);
  const query = unstartedQuery.parse(req.query);
  res.json(
    await productReply(() =>
      getProductReadService().unstarted(
        query.customerId,
        viewerOf(res),
        query.productId,
        query.cursor,
      ),
    ),
  );
});
