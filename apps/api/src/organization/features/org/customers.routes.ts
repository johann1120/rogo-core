import {
  createCustomerBodySchema,
  idParamSchema,
  listQuerySchema,
  updateCustomerBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  serialiseCustomer,
  serialisePage,
  serialiseProduct,
} from '../../../shared/features/_shared/serialise.js';
import { getCustomerService } from '../../core/ports/CustomerService.port.js';

export const customersRouter: ExpressRouter = Router();

customersRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getCustomerService().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  res.json(serialisePage(page, serialiseCustomer));
});

customersRouter.post('/', validate({ body: createCustomerBodySchema }), async (req, res) => {
  const created = await getCustomerService().create(req.body);
  res.status(201).json({ data: serialiseCustomer(created) });
});

customersRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const customer = await getCustomerService().findById(id);
  if (!customer) throw notFound('Customer', id);
  res.json({ data: serialiseCustomer(customer) });
});

customersRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: updateCustomerBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const existing = await getCustomerService().findById(id);
    if (!existing) throw notFound('Customer', id);
    const updated = await getCustomerService().update(id, req.body);
    res.json({ data: serialiseCustomer(updated) });
  },
);

customersRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getCustomerService().findById(id);
  if (!existing) throw notFound('Customer', id);
  await getCustomerService().delete(id);
  res.status(204).send();
});

customersRouter.get(
  '/:id/delete-preview',
  validate({ params: idParamSchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const existing = await getCustomerService().findById(id);
    if (!existing) throw notFound('Customer', id);
    const counts = await getCustomerService().previewDelete(id);
    res.json({ data: counts });
  },
);

customersRouter.get(
  '/:id/products',
  validate({ params: idParamSchema, query: listQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { cursor, limit } = req.query as { cursor?: string; limit?: number };
    const existing = await getCustomerService().findById(id);
    if (!existing) throw notFound('Customer', id);
    const page = await getCustomerService().listChildren(id, {
      ...(cursor !== undefined && { cursor }),
      ...(limit !== undefined && { limit }),
    });
    res.json(serialisePage(page, serialiseProduct));
  },
);
