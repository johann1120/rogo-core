// Draft a request from an attached file (intake detailed design Phase 5;
// _plans/target-chat-and-attachments.md, 2.4):
//   POST /intake/draft-from-attachment — `{ customerId, attachmentId, draft }`
//
// The file is already stored, as an attachment (`POST /api/attachments`), so a drafting failure
// never loses it. A text file is drafted from by the model; anything else answers a note saying
// the analyst will read it. Routes carry zero logic: validate → delegate (`draftFromAttachment`)
// → serialize.

import { type DraftFromAttachmentBody, draftFromAttachmentBodySchema } from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';

import { validate } from '../../../platform/features/middleware/validate.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';

import { draftFromAttachment } from './draft-from-attachment.js';

export const draftFromAttachmentRouter: ExpressRouter = Router();

draftFromAttachmentRouter.post(
  '/draft-from-attachment',
  validate({ body: draftFromAttachmentBodySchema }),
  async (req, res) => {
    const body = req.body as DraftFromAttachmentBody;
    const data = await draftFromAttachment(body);
    if (data === null) {
      throw new HttpError(404, 'NOT_FOUND', `No attachment ${body.attachmentId}`);
    }
    res.json({ data });
  },
);
