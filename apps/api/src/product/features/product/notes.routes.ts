import { productSubjectRefSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getNoteService } from '../../core/notes/NoteService.js';
import { getNoteStore } from '../../core/ports/NoteStore.port.js';
import { getSubjectService } from '../../core/subjects/SubjectService.js';
import { productReply } from './http-errors.js';
import { customerQuery, person, subjectRef, versionFields, writeFields } from './request.js';

export const notesRouter: ExpressRouter = Router();
notesRouter.get(
  '/subjects/:kind/:id/notes',
  validate({ query: customerQuery }),
  async (req, res) => {
    person(req);
    const { customerId } = customerQuery.parse(req.query);
    const { kind, id } = req.params as { kind: string; id: string };
    const subject = await productReply(() =>
      getSubjectService().resolve(customerId, kind, id, viewerOf(res)),
    );
    res.json({ data: await getNoteStore().list(customerId, subject) });
  },
);
notesRouter.post(
  '/subjects/:kind/:id/notes',
  validate({ body: z.object({ ...writeFields, body: z.string().trim().min(1).max(20_000) }) }),
  async (req, res) => {
    const by = person(req);
    const subject = await productReply(() => Promise.resolve(subjectRef(req)));
    res.status(201).json({
      data: await productReply(() =>
        getNoteService().add({ ...req.body, subject, by }, viewerOf(res)),
      ),
    });
  },
);
notesRouter.patch(
  '/subjects/:kind/:id/notes/:noteId',
  validate({ body: z.object({ ...versionFields, body: z.string().trim().min(1).max(20_000) }) }),
  async (req, res) => {
    const by = person(req);
    res.json({
      data: await productReply(() =>
        getNoteService().edit(
          { ...req.body, by, id: req.params['noteId'] },
          viewerOf(res),
          subjectRef(req),
        ),
      ),
    });
  },
);
notesRouter.delete(
  '/subjects/:kind/:id/notes/:noteId',
  validate({ body: z.object(versionFields) }),
  async (req, res) => {
    const by = person(req);
    res.json({
      data: await productReply(() =>
        getNoteService().delete(
          { ...req.body, by, id: req.params['noteId'] },
          viewerOf(res),
          subjectRef(req),
        ),
      ),
    });
  },
);
notesRouter.post(
  '/subjects/:kind/:id/notes/:noteId/move',
  validate({ body: z.object({ ...versionFields, toSubject: productSubjectRefSchema }) }),
  async (req, res) => {
    const by = person(req);
    res.json({
      data: await productReply(() =>
        getNoteService().move(
          { ...req.body, by, id: req.params['noteId'] },
          viewerOf(res),
          subjectRef(req),
        ),
      ),
    });
  },
);
