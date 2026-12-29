import { subjectKindSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getAttachmentAccess } from '../../../work-tracking/core/ports/AttachmentAccess.port.js';
import { requireReadableFile } from '../../core/subject-files/file-subjects.js';
import { getSubjectAttachmentService } from '../../core/subject-files/SubjectAttachmentService.js';
import { productReply } from './http-errors.js';
import { person, subjectRef, writeFields } from './request.js';

export const subjectAttachmentsRouter: ExpressRouter = Router();
subjectAttachmentsRouter.post(
  '/subjects/:kind/:id/attachments',
  validate({ body: z.object({ ...writeFields, fileId: z.uuid() }) }),
  async (req, res) => {
    const by = person(req);
    res.status(201).json({
      data: await productReply(async () => {
        const { customerId, fileId } = req.body;
        await requireReadableFile(getAttachmentAccess(), customerId, fileId, viewerOf(res));
        return getSubjectAttachmentService().add(
          { ...req.body, by, subject: subjectRef(req) },
          viewerOf(res),
        );
      }),
    });
  },
);
subjectAttachmentsRouter.delete(
  '/subjects/:kind/:id/attachments/:fileId',
  validate({ body: z.object(writeFields) }),
  async (req, res) => {
    const by = person(req);
    res.json({
      data: await productReply(() =>
        getSubjectAttachmentService().remove(
          {
            ...req.body,
            by,
            fileId: req.params['fileId'],
            subject: subjectRef(req),
          },
          viewerOf(res),
        ),
      ),
    });
  },
);
subjectAttachmentsRouter.post(
  '/subjects/:kind/:id/attachments/:fileId/move',
  validate({ body: z.object({ ...writeFields, toKind: subjectKindSchema, toId: z.uuid() }) }),
  async (req, res) => {
    const by = person(req);
    const { customerId, opId, toKind, toId } = req.body;
    res.json({
      data: await productReply(async () => {
        const fileId = req.params['fileId'] as string;
        await requireReadableFile(getAttachmentAccess(), customerId, fileId, viewerOf(res));
        return getSubjectAttachmentService().move(
          {
            customerId,
            opId,
            by,
            fileId,
            subject: subjectRef(req),
            toSubject: { kind: toKind, id: toId },
          },
          viewerOf(res),
        );
      }),
    });
  },
);
