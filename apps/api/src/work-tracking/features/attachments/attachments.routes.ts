// Attachments (_plans/target-chat-and-attachments.md, 1.2), mounted at `/api/attachments`:
//
// - `POST /?customerId&filename&contentType`: the body is the file's bytes. The raw parser is this
//   route's own, so auth, the actor and the default deny for Systems run before a byte is read;
//   `express.json` leaves the body alone because the browser sends it as
//   `application/octet-stream`, the declared type in the query. Answers 201 `{ id, filename,
//   contentType, bytes, … }`.
// - `GET /:id`: the bytes. An allowed image is served inline; everything else as a download, and
//   never sniffed.
// - `GET /?ownerKind&ownerId`: an owner's files.
// - `DELETE /:id`: a file nothing links to; a linked one answers 409.
//
// Linking is not a route: an owner links its files in its own write path (`Attachments.link`).
// A person acts on any customer, as on every route today; `customerId` scopes, it does not
// authorize. None declares `allowsSystems()`: a System is refused by the default deny.

import {
  ATTACHMENT_MAX_BYTES,
  type AttachmentListQuery,
  type AttachmentReadQuery,
  type AttachmentUploadQuery,
  type AttachmentWire,
  attachmentListQuerySchema,
  attachmentReadQuerySchema,
  attachmentUploadQuerySchema,
  idParamSchema,
  isAttachmentImage,
  isAttachmentMockup,
} from '@rogo/api-schemas';
import express, { type Router as ExpressRouter, type Request, Router } from 'express';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getAttachmentOwners } from '../../core/ports/AttachmentOwners.port.js';
import {
  type AttachmentFile,
  type AttachmentRefusal,
  AttachmentRefusedError,
  getAttachments,
  type LinkedAttachmentFile,
} from '../../core/ports/Attachments.port.js';

export const attachmentsRouter: ExpressRouter = Router();

const STATUS: Record<AttachmentRefusal, number> = {
  NOT_FOUND: 404,
  EMPTY: 400,
  TOO_LARGE: 413,
  UNSUPPORTED_TYPE: 415,
  CONTENT_MISMATCH: 415,
  LINKED: 409,
  TOO_MANY: 422,
};

async function orAttachmentHttp<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AttachmentRefusedError) {
      throw new HttpError(STATUS[error.refusal], error.refusal, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

export function wireAttachment(file: AttachmentFile | LinkedAttachmentFile): AttachmentWire {
  return {
    id: file.id,
    customerId: file.customerId,
    filename: file.filename,
    contentType: file.contentType,
    bytes: file.bytes,
    createdAt: file.createdAt.toISOString(),
    ...('linkedAt' in file ? { linkedAt: file.linkedAt.toISOString() } : {}),
  };
}

// The default deny keeps Systems out; a request with no person is refused the same way.
function personOf(req: Request): PersonActor {
  const actor = actorOf(req);
  if (actor.kind !== 'person') {
    throw new HttpError(403, 'SYSTEM_NOT_ALLOWED', `${actor.name} may not call this route`);
  }
  return actor;
}

// Any type: the declared one is in the query. One byte over the limit is enough to refuse.
const rawBody = express.raw({ type: () => true, limit: ATTACHMENT_MAX_BYTES });

attachmentsRouter.post(
  '/',
  validate({ query: attachmentUploadQuerySchema }),
  (req, res, next) => {
    rawBody(req, res, (error?: unknown) => {
      const { type } = (error ?? {}) as { type?: unknown };
      if (type === 'entity.too.large') {
        next(
          new HttpError(
            413,
            'TOO_LARGE',
            `The file is over the ${String(ATTACHMENT_MAX_BYTES)}-byte limit.`,
          ),
        );
        return;
      }
      next(error);
    });
  },
  async (req, res) => {
    const by = personOf(req);
    const { customerId, filename, contentType } = req.query as unknown as AttachmentUploadQuery;
    const content = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const file = await orAttachmentHttp(() =>
      getAttachments().upload(by, { customerId, filename, contentType, content }),
    );
    res.status(201).json({ data: wireAttachment(file) });
  },
);

attachmentsRouter.get('/', validate({ query: attachmentListQuerySchema }), async (req, res) => {
  const reader = personOf(req);
  const { customerId, ownerKind, ownerId } = req.query as unknown as AttachmentListQuery;
  if (
    (await getAttachmentOwners().customerOf({ kind: ownerKind, id: ownerId }, reader)) !==
    customerId
  )
    throw new HttpError(404, 'NOT_FOUND', 'Attachment owner not found');
  const files = await getAttachments().ofOwner({ kind: ownerKind, id: ownerId });
  if (files.some((file) => file.customerId !== customerId))
    throw new HttpError(404, 'NOT_FOUND', 'Attachment owner not found');
  res.json({ data: files.map((file) => wireAttachment(file)) });
});

attachmentsRouter.get(
  '/:id',
  validate({ params: idParamSchema, query: attachmentReadQuerySchema }),
  async (req, res) => {
    const reader = personOf(req);
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as AttachmentReadQuery;
    const metadata = await getAttachments().get(id);
    if (metadata?.customerId !== customerId)
      throw new HttpError(404, 'NOT_FOUND', `No attachment ${id}`);
    const owners = await getAttachments().ownersOf(id);
    const customers = await Promise.all(
      owners.map((owner) => getAttachmentOwners().customerOf(owner, reader)),
    );
    if (customers.some((ownerCustomer) => ownerCustomer !== customerId))
      throw new HttpError(404, 'NOT_FOUND', `No attachment ${id}`);
    const found = await getAttachments().read(id);
    if (found === null) throw new HttpError(404, 'NOT_FOUND', `No attachment ${id}`);
    const { file, content } = found;
    const disposition = isAttachmentImage(file.contentType) ? 'inline' : 'attachment';
    res.setHeader('Content-Type', file.contentType);
    if (isAttachmentMockup(file.contentType)) res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Content-Length', String(content.byteLength));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
    );
    // A file never changes under its id; a person's browser may keep it.
    res.setHeader('Cache-Control', 'private, max-age=86400, immutable');
    res.status(200).end(content);
  },
);

attachmentsRouter.delete('/:id', validate({ params: idParamSchema }), async (req, res) => {
  personOf(req);
  const { id } = req.params as { id: string };
  await orAttachmentHttp(() => getAttachments().remove(id));
  res.status(204).end();
});
