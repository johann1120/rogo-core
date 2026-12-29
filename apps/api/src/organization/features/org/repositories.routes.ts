import {
  createRepositoryBodySchema,
  idParamSchema,
  listQuerySchema,
  updateRepositoryBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import { serialisePage, serialiseRepository } from '../../../shared/features/_shared/serialise.js';
import { getRepositoryService } from '../../core/ports/RepositoryService.port.js';
import { repositoryAreaMap } from '../../core/repository-area-map.js';

export const repositoriesRouter: ExpressRouter = Router();

repositoriesRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getRepositoryService().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  res.json(serialisePage(page, serialiseRepository));
});

repositoriesRouter.post('/', validate({ body: createRepositoryBodySchema }), async (req, res) => {
  const created = await getRepositoryService().create(req.body);
  res.status(201).json({ data: serialiseRepository(created) });
});

repositoriesRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const repo = await getRepositoryService().findById(id);
  if (!repo) throw notFound('Repository', id);
  res.json({ data: serialiseRepository(repo) });
});

// Code map for the intake surface's area picker: compile the repo's
// nested `_rogo/functional-areas.yaml` files at the default branch tip (bare clone — no
// worktree exists at compose time). A git failure (bad URL, empty repo)
// degrades to an empty index with a warning: the picker simply doesn't show,
// the surface stays usable.
repositoriesRouter.get('/:id/area-map', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const data = await repositoryAreaMap(id);
  if (data === null) throw notFound('Repository', id);
  res.json({ data });
});

repositoriesRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: updateRepositoryBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const existing = await getRepositoryService().findById(id);
    if (!existing) throw notFound('Repository', id);
    const updated = await getRepositoryService().update(id, req.body);
    res.json({ data: serialiseRepository(updated) });
  },
);

repositoriesRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getRepositoryService().findById(id);
  if (!existing) throw notFound('Repository', id);
  await getRepositoryService().delete(id);
  res.status(204).send();
});
