import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getDescriptionService } from '../../core/descriptions/DescriptionService.js';
import { getDescriptionStore } from '../../core/ports/DescriptionStore.port.js';
import { getSubjectService } from '../../core/subjects/SubjectService.js';
import { productReply } from './http-errors.js';
import { customerQuery, person, subjectRef, writeFields } from './request.js';

export const descriptionsRouter: ExpressRouter = Router();
const revisionFields = { ...writeFields, baseRevision: z.number().int().min(0) };
descriptionsRouter.get(
  '/subjects/:kind/:id/description/revisions',
  validate({ query: customerQuery }),
  async (req, res) => {
    person(req);
    const { customerId } = customerQuery.parse(req.query);
    const { kind, id } = req.params as { kind: string; id: string };
    const subject = await productReply(() =>
      getSubjectService().resolve(customerId, kind, id, viewerOf(res)),
    );
    res.json({ data: await getDescriptionStore().revisions(customerId, subject) });
  },
);
descriptionsRouter.put(
  '/subjects/:kind/:id/description',
  validate({
    body: z.object({
      ...revisionFields,
      body: z.string().max(100_000),
      sourceNoteIds: z.array(z.uuid()).default([]),
    }),
  }),
  async (req, res) => {
    const by = person(req);
    const subject = await productReply(() => Promise.resolve(subjectRef(req)));
    res.json({
      data: await productReply(() =>
        getDescriptionService().write(
          { ...req.body, by, subject, source: 'person' },
          viewerOf(res),
        ),
      ),
    });
  },
);
descriptionsRouter.post(
  '/subjects/:kind/:id/description/restore',
  validate({ body: z.object({ ...revisionFields, revision: z.number().int().positive() }) }),
  async (req, res) => {
    const by = person(req);
    const subject = await productReply(() => Promise.resolve(subjectRef(req)));
    res.json({
      data: await productReply(() =>
        getDescriptionService().restore({ ...req.body, by, subject }, viewerOf(res)),
      ),
    });
  },
);
