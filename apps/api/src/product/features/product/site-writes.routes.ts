import {
  SITE_FILE_MAX_BYTES,
  type SiteAddFileQuery,
  type SiteAddNoteBody,
  type SiteArchiveAreaBody,
  type SiteCreateAreaBody,
  type SiteCreateRequestBody,
  type SiteEditRequestBody,
  type SiteMoveAreaBody,
  type SiteOrderBody,
  type SiteQuestionAnswersBody,
  type SiteRenameAreaBody,
  siteAddFileQuerySchema,
  siteAddNoteBodySchema,
  siteArchiveAreaBodySchema,
  siteCreateAreaBodySchema,
  siteCreateRequestBodySchema,
  siteEditRequestBodySchema,
  siteMoveAreaBodySchema,
  siteOrderBodySchema,
  siteQuestionAnswersBodySchema,
  siteRenameAreaBodySchema,
} from '@rogo/site-api';
import express, { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';
import { siteCallerOf } from '../../../platform/features/middleware/site-caller.js';
import { sitePlaceOf } from '../../../platform/features/middleware/site-decision.js';
import { SiteError } from '../../../platform/features/middleware/site-errors.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getSiteQuestions } from '../../core/site/site-questions.js';
import { getSiteWrites, type SiteWriter } from '../../core/site/site-writes.js';
import { siteWrite } from './site-write-errors.js';

export const siteWritesRouter: ExpressRouter = Router();

const PLACE = '/products/:productId';
const idParams = z.object({ productId: z.string(), id: z.uuid() });

function writerOf(req: Request): SiteWriter {
  const caller = siteCallerOf(req);
  return { actor: caller.actor, personId: caller.person.id, siteId: caller.site.id };
}

function idOf(req: Request): string {
  const params = idParams.safeParse(req.params);
  if (!params.success) throw new SiteError('NOT_FOUND');
  return params.data.id;
}

siteWritesRouter.patch(
  `${PLACE}/requests/:id`,
  validate({ body: siteEditRequestBodySchema }),
  async (req, res) => {
    const id = idOf(req);
    const body = req.body as SiteEditRequestBody;
    const data = await siteWrite(() =>
      getSiteWrites().editRequest(sitePlaceOf(req), writerOf(req), id, body, viewerOf(res)),
    );
    res.json({ data });
  },
);

siteWritesRouter.post(
  `${PLACE}/requests`,
  validate({ body: siteCreateRequestBodySchema }),
  async (req, res) => {
    const body = req.body as SiteCreateRequestBody;
    const data = await siteWrite(() =>
      getSiteWrites().createRequest(sitePlaceOf(req), writerOf(req), body, viewerOf(res)),
    );
    res.status(201).json({ data });
  },
);

siteWritesRouter.post(
  `${PLACE}/requests/:id/notes`,
  validate({ body: siteAddNoteBodySchema }),
  async (req, res) => {
    const body = req.body as SiteAddNoteBody;
    const id = idOf(req);
    const data = await siteWrite(() =>
      getSiteWrites().addNote(sitePlaceOf(req), writerOf(req), id, body, viewerOf(res)),
    );
    res.status(201).json({ data });
  },
);

const rawFile = express.raw({ type: () => true, limit: SITE_FILE_MAX_BYTES });

siteWritesRouter.post(
  `${PLACE}/requests/:id/files`,
  validate({ query: siteAddFileQuerySchema }),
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
    const { name, contentType } = req.query as unknown as SiteAddFileQuery;
    const id = idOf(req);
    const content = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const data = await siteWrite(() =>
      getSiteWrites().addFile(
        sitePlaceOf(req),
        writerOf(req),
        id,
        {
          filename: name,
          contentType,
          content,
        },
        viewerOf(res),
      ),
    );
    res.status(201).json({ data });
  },
);

siteWritesRouter.put(
  `${PLACE}/requests/:id/after`,
  validate({ body: siteOrderBodySchema }),
  async (req, res) => {
    const { afterId } = req.body as SiteOrderBody;
    const id = idOf(req);
    await siteWrite(() =>
      getSiteWrites().putAfter(sitePlaceOf(req), writerOf(req), id, afterId, viewerOf(res)),
    );
    res.status(204).end();
  },
);

siteWritesRouter.post(
  `${PLACE}/areas`,
  validate({ body: siteCreateAreaBodySchema }),
  async (req, res) => {
    const body = req.body as SiteCreateAreaBody;
    const data = await siteWrite(() =>
      getSiteWrites().createArea(sitePlaceOf(req), writerOf(req), body),
    );
    res.status(201).json({ data });
  },
);

siteWritesRouter.patch(
  `${PLACE}/areas/:id`,
  validate({ body: siteRenameAreaBodySchema }),
  async (req, res) => {
    const body = req.body as SiteRenameAreaBody;
    const id = idOf(req);
    const data = await siteWrite(() =>
      getSiteWrites().renameArea(sitePlaceOf(req), writerOf(req), id, body),
    );
    res.json({ data });
  },
);

siteWritesRouter.put(
  `${PLACE}/areas/:id/parent`,
  validate({ body: siteMoveAreaBodySchema }),
  async (req, res) => {
    const body = req.body as SiteMoveAreaBody;
    const id = idOf(req);
    const data = await siteWrite(() =>
      getSiteWrites().moveArea(sitePlaceOf(req), writerOf(req), id, body),
    );
    res.json({ data });
  },
);

siteWritesRouter.put(
  `${PLACE}/areas/:id/archive`,
  validate({ body: siteArchiveAreaBodySchema }),
  async (req, res) => {
    const body = req.body as SiteArchiveAreaBody;
    const id = idOf(req);
    const data = await siteWrite(() =>
      getSiteWrites().archiveArea(sitePlaceOf(req), writerOf(req), id, body),
    );
    res.json({ data });
  },
);

siteWritesRouter.get(`${PLACE}/requests/:id/questions`, async (req, res) => {
  const data = await siteWrite(() =>
    getSiteQuestions().open(sitePlaceOf(req), writerOf(req), idOf(req), viewerOf(res)),
  );
  res.json({ data });
});

siteWritesRouter.post(
  `${PLACE}/requests/:id/questions/answers`,
  validate({ body: siteQuestionAnswersBodySchema }),
  async (req, res) => {
    const body = req.body as SiteQuestionAnswersBody;
    const data = await siteWrite(() =>
      getSiteQuestions().answer(sitePlaceOf(req), writerOf(req), idOf(req), body, viewerOf(res)),
    );
    res.json({ data });
  },
);
