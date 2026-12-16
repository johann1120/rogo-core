import {
  createProductBodySchema,
  idParamSchema,
  listQuerySchema,
  updateProductBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  serialisePage,
  serialiseProduct,
  serialiseProject,
} from '../../../shared/features/_shared/serialise.js';
import { getProductService } from '../../core/ports/ProductService.port.js';

export const productsRouter: ExpressRouter = Router();

productsRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getProductService().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  res.json(serialisePage(page, serialiseProduct));
});

productsRouter.post('/', validate({ body: createProductBodySchema }), async (req, res) => {
  const created = await getProductService().create(req.body);
  res.status(201).json({ data: serialiseProduct(created) });
});

productsRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const product = await getProductService().findById(id);
  if (!product) throw notFound('Product', id);
  res.json({ data: serialiseProduct(product) });
});

productsRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: updateProductBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const existing = await getProductService().findById(id);
    if (!existing) throw notFound('Product', id);
    const updated = await getProductService().update(id, req.body);
    res.json({ data: serialiseProduct(updated) });
  },
);

productsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getProductService().findById(id);
  if (!existing) throw notFound('Product', id);
  await getProductService().delete(id);
  res.status(204).send();
});

productsRouter.get('/:id/delete-preview', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getProductService().findById(id);
  if (!existing) throw notFound('Product', id);
  const counts = await getProductService().previewDelete(id);
  res.json({ data: counts });
});

productsRouter.get(
  '/:id/projects',
  validate({ params: idParamSchema, query: listQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { cursor, limit } = req.query as { cursor?: string; limit?: number };
    const existing = await getProductService().findById(id);
    if (!existing) throw notFound('Product', id);
    const page = await getProductService().listChildren(id, {
      ...(cursor !== undefined && { cursor }),
      ...(limit !== undefined && { limit }),
    });
    res.json(serialisePage(page, serialiseProject));
  },
);
