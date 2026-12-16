import {
  createClientBodySchema,
  idParamSchema,
  listQuerySchema,
  updateClientBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  serialiseClient,
  serialiseCustomer,
  serialisePage,
} from '../../../shared/features/_shared/serialise.js';
import { getClientService } from '../../core/ports/ClientService.port.js';

export const clientsRouter: ExpressRouter = Router();

clientsRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getClientService().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  res.json(serialisePage(page, serialiseClient));
});

clientsRouter.post('/', validate({ body: createClientBodySchema }), async (req, res) => {
  const created = await getClientService().create(req.body);
  res.status(201).json({ data: serialiseClient(created) });
});

clientsRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const client = await getClientService().findById(id);
  if (!client) throw notFound('Client', id);
  res.json({ data: serialiseClient(client) });
});

clientsRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: updateClientBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const existing = await getClientService().findById(id);
    if (!existing) throw notFound('Client', id);
    const updated = await getClientService().update(id, req.body);
    res.json({ data: serialiseClient(updated) });
  },
);

clientsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getClientService().findById(id);
  if (!existing) throw notFound('Client', id);
  await getClientService().delete(id);
  res.status(204).send();
});

clientsRouter.get('/:id/delete-preview', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getClientService().findById(id);
  if (!existing) throw notFound('Client', id);
  const counts = await getClientService().previewDelete(id);
  res.json({ data: counts });
});

clientsRouter.get(
  '/:id/customers',
  validate({ params: idParamSchema, query: listQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { cursor, limit } = req.query as { cursor?: string; limit?: number };
    const existing = await getClientService().findById(id);
    if (!existing) throw notFound('Client', id);
    const page = await getClientService().listChildren(id, {
      ...(cursor !== undefined && { cursor }),
      ...(limit !== undefined && { limit }),
    });
    res.json(serialisePage(page, serialiseCustomer));
  },
);
