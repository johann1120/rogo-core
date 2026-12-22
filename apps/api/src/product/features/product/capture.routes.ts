import { productSubjectRefSchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { captureIdea, captureNote } from '../../core/capture/capture.js';
import { productReply } from './http-errors.js';
import { person, writeFields } from './request.js';

const content = {
  ...writeFields,
  body: z.string().max(20_000),
  fileIds: z.array(z.uuid()).max(20).default([]),
};
const input = z.discriminatedUnion('as', [
  z.object({
    ...content,
    as: z.literal('idea'),
    projectId: z.uuid(),
    title: z.string().trim().min(1).max(255),
  }),
  z.object({ ...content, as: z.literal('note'), subject: productSubjectRefSchema }),
]);
export const captureRouter: ExpressRouter = Router();
captureRouter.post('/capture', validate({ body: input }), async (req, res) => {
  const by = person(req);
  const args = input.parse(req.body);
  res.status(201).json({
    data: await productReply(async () =>
      args.as === 'idea'
        ? captureIdea({ ...args, by }, viewerOf(res))
        : captureNote({ ...args, by }, viewerOf(res)),
    ),
  });
});
