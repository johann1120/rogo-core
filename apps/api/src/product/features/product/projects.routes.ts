import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { getOrgWrites, OrgWriteError } from '../../../organization/core/ports/OrgWrites.port.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { productChange } from '../../core/activity/changed.js';
import { person, versionFields, writeFields } from './request.js';

export const projectsRouter: ExpressRouter = Router();
async function reply<T>(customerId: string, change: () => Promise<T>) {
  try {
    return await productChange(customerId, change());
  } catch (error) {
    if (error instanceof OrgWriteError)
      throw new HttpError(
        error.code === 'NOT_FOUND' ? 404 : 409,
        error.code,
        error.message,
        undefined,
        { cause: error },
      );
    throw error;
  }
}
projectsRouter.post(
  '/projects',
  validate({
    body: z.object({
      ...writeFields,
      productId: z.uuid(),
      name: z.string().trim().min(1).max(255),
    }),
  }),
  async (req, res) => {
    person(req);
    res.status(201).json({
      data: await reply(req.body.customerId, () => getOrgWrites().createProject(req.body)),
    });
  },
);
projectsRouter.patch(
  '/projects/:id',
  validate({ body: z.object({ ...versionFields, name: z.string().trim().min(1).max(255) }) }),
  async (req, res) => {
    person(req);
    res.json({
      data: await reply(req.body.customerId, () =>
        getOrgWrites().renameProject({ ...req.body, projectId: req.params['id'] }),
      ),
    });
  },
);
