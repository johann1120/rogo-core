import { isAttachmentImage, isAttachmentMockup } from '@rogo/api-schemas';
import {
  SITE_FILE_MAX_BYTES,
  type SiteAnswersBody,
  type SiteConversationEventsQuery,
  type SiteConversationOpenBody,
  type SiteConversationUpdateBody,
  type SiteConversationUploadQuery,
  type SiteMessageBody,
  siteAnswersBodySchema,
  siteConversationEventsQuerySchema,
  siteConversationOpenBodySchema,
  siteConversationsQuerySchema,
  siteConversationUpdateBodySchema,
  siteConversationUploadQuerySchema,
  siteMessageBodySchema,
} from '@rogo/site-api';
import express, {
  type Router as ExpressRouter,
  type Request,
  type Response,
  Router,
} from 'express';
import { z } from 'zod';
import { siteCallerOf } from '../../../platform/features/middleware/site-caller.js';
import { sitePlaceOf } from '../../../platform/features/middleware/site-decision.js';
import { SiteError } from '../../../platform/features/middleware/site-errors.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { AttachmentFile } from '../../../work-tracking/core/ports/Attachments.port.js';
import {
  type AttachmentRefusal,
  AttachmentRefusedError,
} from '../../../work-tracking/core/ports/Attachments.port.js';
import { AskRefusedError } from '../../core/assist/errors.js';
import {
  getSiteConversations,
  positionOf,
  type SiteAsker,
  SiteConversationLimit,
  SiteMessageReused,
} from '../../core/assist/site-conversations.js';

export const siteConversationsRouter: ExpressRouter = Router();

const LIST = '/products/:productId/conversations';
const ONE = `${LIST}/:id`;
const PROPOSAL = `${ONE}/proposals/:pid`;

const oneParams = z.object({ productId: z.string(), id: z.uuid() });
const proposalParams = oneParams.extend({ pid: z.uuid() });

function askerOf(req: Request): SiteAsker {
  const caller = siteCallerOf(req);
  return { sub: caller.actor.sub, personId: caller.person.id, siteId: caller.site.id };
}

function idOf(req: Request): string {
  const params = oneParams.safeParse(req.params);
  if (!params.success) throw new SiteError('NOT_FOUND');
  return params.data.id;
}

function proposalOf(req: Request): { id: string; proposalId: string } {
  const params = proposalParams.safeParse(req.params);
  if (!params.success) throw new SiteError('NOT_FOUND');
  return { id: params.data.id, proposalId: params.data.pid };
}

const FILE_REASONS = new Map<AttachmentRefusal, 'file_too_large' | 'file_type' | 'too_many_files'>([
  ['TOO_LARGE', 'file_too_large'],
  ['EMPTY', 'file_type'],
  ['UNSUPPORTED_TYPE', 'file_type'],
  ['CONTENT_MISMATCH', 'file_type'],
  ['TOO_MANY', 'too_many_files'],
]);

async function answered<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SiteMessageReused)
      throw new SiteError('INVALID', undefined, { reason: 'operation_reused' }, { cause: error });
    if (error instanceof SiteConversationLimit)
      throw new SiteError(
        'LIMIT_REACHED',
        undefined,
        {
          reason: error.reason,
          ...(error.retryAt !== null && { retryAt: error.retryAt.toISOString() }),
        },
        { cause: error },
      );
    if (error instanceof AttachmentRefusedError) {
      const reason = FILE_REASONS.get(error.refusal);
      throw new SiteError('INVALID', undefined, reason === undefined ? {} : { reason }, {
        cause: error,
      });
    }
    if (error instanceof AskRefusedError && error.code === 'NO_AGENT')
      throw new SiteError('UNAVAILABLE', undefined, {}, { cause: error });
    throw error;
  }
}

siteConversationsRouter.post(
  LIST,
  validate({ body: siteConversationOpenBodySchema }),
  async (req, res) => {
    const { subject } = req.body as SiteConversationOpenBody;
    const data = await answered(() =>
      getSiteConversations().open(askerOf(req), sitePlaceOf(req), subject, viewerOf(res)),
    );
    res.status(201).json({ data });
  },
);

siteConversationsRouter.get('/products/:productId/conversation', async (req, res) => {
  const data = await answered(() =>
    getSiteConversations().current(askerOf(req), sitePlaceOf(req), viewerOf(res)),
  );
  res.json({ data });
});

siteConversationsRouter.post('/products/:productId/conversation/next', async (req, res) => {
  const data = await answered(() =>
    getSiteConversations().next(askerOf(req), sitePlaceOf(req), viewerOf(res)),
  );
  res.status(201).json({ data });
});

const rawFile = express.raw({ type: () => true, limit: SITE_FILE_MAX_BYTES });

siteConversationsRouter.post(
  '/products/:productId/conversation/files',
  validate({ query: siteConversationUploadQuerySchema }),
  (req, res, next) => {
    rawFile(req, res, (error?: unknown) => {
      const { type } = (error ?? {}) as { type?: unknown };
      if (type === 'entity.too.large') {
        next(new SiteError('INVALID', undefined, { reason: 'file_too_large' }, { cause: error }));
        return;
      }
      next(error);
    });
  },
  async (req, res) => {
    const { name, contentType } = req.query as unknown as SiteConversationUploadQuery;
    const content = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const data = await answered(() =>
      getSiteConversations().upload(askerOf(req), sitePlaceOf(req), {
        name,
        contentType,
        content,
      }),
    );
    res.status(201).json({ data });
  },
);

siteConversationsRouter.get('/products/:productId/conversation/files', async (req, res) => {
  const files = await getSiteConversations().files(askerOf(req), sitePlaceOf(req));
  res.json({ data: { files } });
});

siteConversationsRouter.get(
  LIST,
  validate({ query: siteConversationsQuerySchema }),
  async (req, res) => {
    const { before, q } = req.query as { before?: string; q?: string };
    const after = before === undefined ? undefined : positionOf(before);
    if (after === null) throw new SiteError('INVALID');
    const data = await getSiteConversations().page(askerOf(req), sitePlaceOf(req), after, q);
    res.json({ data });
  },
);

siteConversationsRouter.post(
  `${ONE}/messages`,
  validate({ body: siteMessageBodySchema }),
  async (req, res) => {
    const id = idOf(req);
    const body = req.body as SiteMessageBody;
    const outcome = await answered(() =>
      getSiteConversations().message(askerOf(req), sitePlaceOf(req), id, body, viewerOf(res)),
    );
    res.status(202).json({ data: { outcome } });
  },
);

siteConversationsRouter.post(
  `${ONE}/answers`,
  validate({ body: siteAnswersBodySchema }),
  async (req, res) => {
    const id = idOf(req);
    const body = req.body as SiteAnswersBody;
    await answered(() => getSiteConversations().answer(askerOf(req), sitePlaceOf(req), id, body));
    res.status(202).json({ data: { done: true } });
  },
);

siteConversationsRouter.get(
  `${ONE}/events`,
  validate({ query: siteConversationEventsQuerySchema }),
  async (req, res) => {
    const id = idOf(req);
    const { after } = req.query as SiteConversationEventsQuery;
    const data = await getSiteConversations().events(
      askerOf(req),
      sitePlaceOf(req),
      id,
      after ?? 0,
    );
    res.json({ data });
  },
);

siteConversationsRouter.post(`${PROPOSAL}/accept`, async (req, res) => {
  const { id, proposalId } = proposalOf(req);
  const done = await answered(() =>
    getSiteConversations().decide(
      askerOf(req),
      sitePlaceOf(req),
      id,
      proposalId,
      'approve',
      viewerOf(res),
    ),
  );
  res.json({ data: { done } });
});

siteConversationsRouter.post(`${PROPOSAL}/dismiss`, async (req, res) => {
  const { id, proposalId } = proposalOf(req);
  const done = await answered(() =>
    getSiteConversations().decide(
      askerOf(req),
      sitePlaceOf(req),
      id,
      proposalId,
      'reject',
      viewerOf(res),
    ),
  );
  res.json({ data: { done } });
});

siteConversationsRouter.post(`${PROPOSAL}/undo`, async (req, res) => {
  const { id, proposalId } = proposalOf(req);
  await answered(() =>
    getSiteConversations().undo(askerOf(req), sitePlaceOf(req), id, proposalId, viewerOf(res)),
  );
  res.json({ data: { done: true } });
});

siteConversationsRouter.get(`${ONE}/files`, async (req, res) => {
  const id = idOf(req);
  const files = await answered(() =>
    getSiteConversations().threadFiles(askerOf(req), sitePlaceOf(req), id),
  );
  res.json({ data: { files } });
});

const threadFileParams = z.object({ productId: z.string(), id: z.string(), fileId: z.uuid() });

siteConversationsRouter.get(`${ONE}/files/:fileId`, async (req, res, next) => {
  const params = threadFileParams.safeParse(req.params);
  if (!params.success) {
    next();
    return;
  }
  const found = await answered(() =>
    getSiteConversations().threadFile(
      askerOf(req),
      sitePlaceOf(req),
      params.data.id,
      params.data.fileId,
    ),
  );
  if (found === null) {
    next();
    return;
  }
  sendFile(res, found);
});

function sendFile(res: Response, { file, content }: { file: AttachmentFile; content: Buffer }) {
  const disposition = isAttachmentImage(file.contentType) ? 'inline' : 'attachment';
  res.setHeader('Content-Type', file.contentType);
  if (isAttachmentMockup(file.contentType)) res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Content-Length', String(content.byteLength));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
  );
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).end(content);
}

const fileParams = z.object({ productId: z.string(), id: z.uuid() });

siteConversationsRouter.get('/products/:productId/files/:id', async (req, res, next) => {
  const params = fileParams.safeParse(req.params);
  if (!params.success) {
    next();
    return;
  }
  const found = await getSiteConversations().file(askerOf(req), sitePlaceOf(req), params.data.id);
  if (found === null) {
    next();
    return;
  }
  sendFile(res, found);
});

siteConversationsRouter.patch(
  ONE,
  validate({ body: siteConversationUpdateBodySchema }),
  async (req, res) => {
    const id = idOf(req);
    const body = req.body as SiteConversationUpdateBody;
    const data = await answered(() =>
      getSiteConversations().update(askerOf(req), sitePlaceOf(req), id, body),
    );
    res.json({ data });
  },
);

siteConversationsRouter.post(`${ONE}/stop`, async (req, res) => {
  const id = idOf(req);
  await answered(() => getSiteConversations().stop(askerOf(req), sitePlaceOf(req), id));
  res.status(202).json({ data: { done: true } });
});

siteConversationsRouter.post(`${ONE}/close`, async (req, res) => {
  const id = idOf(req);
  await answered(() => getSiteConversations().close(askerOf(req), sitePlaceOf(req), id));
  res.json({ data: { done: true } });
});
