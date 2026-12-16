import { isAttachmentImage } from '@rogo/api-schemas';
import {
  type SiteAnswersBody,
  type SiteConversationEventsQuery,
  type SiteConversationOpenBody,
  type SiteMessageBody,
  siteAnswersBodySchema,
  siteConversationEventsQuerySchema,
  siteConversationOpenBodySchema,
  siteMessageBodySchema,
} from '@rogo/site-api';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';
import { siteCallerOf } from '../../../platform/features/middleware/site-caller.js';
import { sitePlaceOf } from '../../../platform/features/middleware/site-decision.js';
import { SiteError } from '../../../platform/features/middleware/site-errors.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { AskRefusedError } from '../../core/assist/errors.js';
import {
  getSiteConversations,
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
      getSiteConversations().open(askerOf(req), sitePlaceOf(req), subject),
    );
    res.status(201).json({ data });
  },
);

siteConversationsRouter.get(LIST, async (req, res) => {
  const conversations = await getSiteConversations().list(askerOf(req), sitePlaceOf(req));
  res.json({ data: { conversations } });
});

siteConversationsRouter.post(
  `${ONE}/messages`,
  validate({ body: siteMessageBodySchema }),
  async (req, res) => {
    const id = idOf(req);
    const body = req.body as SiteMessageBody;
    const outcome = await answered(() =>
      getSiteConversations().message(askerOf(req), sitePlaceOf(req), id, body),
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
    getSiteConversations().decide(askerOf(req), sitePlaceOf(req), id, proposalId, 'approve'),
  );
  res.json({ data: { done } });
});

siteConversationsRouter.post(`${PROPOSAL}/dismiss`, async (req, res) => {
  const { id, proposalId } = proposalOf(req);
  const done = await answered(() =>
    getSiteConversations().decide(askerOf(req), sitePlaceOf(req), id, proposalId, 'reject'),
  );
  res.json({ data: { done } });
});

siteConversationsRouter.post(`${PROPOSAL}/undo`, async (req, res) => {
  const { id, proposalId } = proposalOf(req);
  await answered(() => getSiteConversations().undo(askerOf(req), sitePlaceOf(req), id, proposalId));
  res.json({ data: { done: true } });
});

const fileParams = z.object({ productId: z.string(), id: z.uuid() });

siteConversationsRouter.get('/products/:productId/files/:id', async (req, res, next) => {
  const params = fileParams.safeParse(req.params);
  if (!params.success) {
    next();
    return;
  }
  const found = await getSiteConversations().image(askerOf(req), sitePlaceOf(req), params.data.id);
  if (found === null) {
    next();
    return;
  }
  const { file, content } = found;
  if (!isAttachmentImage(file.contentType)) throw new SiteError('NOT_FOUND');
  res.setHeader('Content-Type', file.contentType);
  res.setHeader('Content-Length', String(content.byteLength));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', 'inline');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).end(content);
});

siteConversationsRouter.post(`${ONE}/close`, async (req, res) => {
  const id = idOf(req);
  await answered(() => getSiteConversations().close(askerOf(req), sitePlaceOf(req), id));
  res.json({ data: { done: true } });
});
