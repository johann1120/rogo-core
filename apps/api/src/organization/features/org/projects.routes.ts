import {
  createProjectBodySchema,
  idParamSchema,
  listQuerySchema,
  updateProjectBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { validate } from '../../../platform/features/middleware/validate.js';
import { notFound } from '../../../shared/features/_shared/httpErrors.js';
import {
  serialisePage,
  serialiseProject,
  serialiseRepository,
} from '../../../shared/features/_shared/serialise.js';
import { getProjectService } from '../../core/ports/ProjectService.port.js';

export const projectsRouter: ExpressRouter = Router();

projectsRouter.get('/', validate({ query: listQuerySchema }), async (req, res) => {
  const { cursor, limit } = req.query as { cursor?: string; limit?: number };
  const page = await getProjectService().list({
    ...(cursor !== undefined && { cursor }),
    ...(limit !== undefined && { limit }),
  });
  res.json(serialisePage(page, serialiseProject));
});

projectsRouter.post('/', validate({ body: createProjectBodySchema }), async (req, res) => {
  const created = await getProjectService().create(req.body);
  res.status(201).json({ data: serialiseProject(created) });
});

projectsRouter.get('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const project = await getProjectService().findById(id);
  if (!project) throw notFound('Project', id);
  res.json({ data: serialiseProject(project) });
});

projectsRouter.put(
  '/:id',
  validate({ params: idParamSchema, body: updateProjectBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const existing = await getProjectService().findById(id);
    if (!existing) throw notFound('Project', id);
    const updated = await getProjectService().update(id, req.body);
    res.json({ data: serialiseProject(updated) });
  },
);

projectsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getProjectService().findById(id);
  if (!existing) throw notFound('Project', id);
  await getProjectService().delete(id);
  res.status(204).send();
});

projectsRouter.get('/:id/delete-preview', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const existing = await getProjectService().findById(id);
  if (!existing) throw notFound('Project', id);
  const counts = await getProjectService().previewDelete(id);
  res.json({ data: counts });
});

projectsRouter.get(
  '/:id/repositories',
  validate({ params: idParamSchema, query: listQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { cursor, limit } = req.query as { cursor?: string; limit?: number };
    const existing = await getProjectService().findById(id);
    if (!existing) throw notFound('Project', id);
    const page = await getProjectService().listChildren(id, {
      ...(cursor !== undefined && { cursor }),
      ...(limit !== undefined && { limit }),
    });
    res.json(serialisePage(page, serialiseRepository));
  },
);
