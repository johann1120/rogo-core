import { isAttachmentImage, isAttachmentMockup } from '@rogo/api-schemas';
import {
  SITE_DONE_PAGE,
  type SiteEventsQuery,
  type SiteRelatedBody,
  type SiteRequestsQuery,
  type SiteSimilarQuery,
  siteEventsQuerySchema,
  siteRelatedBodySchema,
  siteRequestsQuerySchema,
  siteSimilarQuerySchema,
} from '@rogo/site-api';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { getRequestProgress } from '../../../dispatch/core/ports/RequestProgress.port.js';
import { siteCallerOf } from '../../../platform/features/middleware/site-caller.js';
import { sitePlaceOf } from '../../../platform/features/middleware/site-decision.js';
import { SiteError } from '../../../platform/features/middleware/site-errors.js';
import {
  getSiteStreams,
  siteStreamCheck,
} from '../../../platform/features/middleware/site-stream.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getRequestControls } from '../../core/site/request-controls.js';
import { getSiteEvents } from '../../core/site/site-events.js';
import { getSiteFunctionalAreas } from '../../core/site/site-functional-areas.js';
import { getSiteIntakeReview } from '../../core/site/site-intake-review.js';
import { getSiteRequests, SiteCursorError } from '../../core/site/site-requests.js';
import { getSiteSimilar, SiteLimitReached } from '../../core/site/site-similar.js';
import { SiteWriteRefused } from '../../core/site/site-writes.js';
import { getProductReadService } from '../../core/subjects/ProductReadService.js';

export const siteProductRouter: ExpressRouter = Router();

const PLACE = '/products/:productId';
const idParams = z.object({ productId: z.string(), id: z.uuid() });
const notFound = () => new HttpError(404, 'NOT_FOUND', 'Not found.');

siteProductRouter.get(`${PLACE}/areas`, async (req, res) => {
  res.json(await getProductReadService().siteAreaTree(sitePlaceOf(req)));
});

siteProductRouter.get(`${PLACE}/components`, async (req, res) => {
  res.json({ data: { projects: await getSiteFunctionalAreas().of(sitePlaceOf(req)) } });
});

siteProductRouter.get(
  `${PLACE}/requests`,
  validate({ query: siteRequestsQuerySchema }),
  async (req, res) => {
    const { done, limit } = req.query as SiteRequestsQuery;
    const me = siteCallerOf(req).person.id;
    if (done === undefined) {
      res.json({ data: await getSiteRequests().list(sitePlaceOf(req), me, viewerOf(res)) });
      return;
    }
    try {
      const cursor = done.slice('before:'.length);
      res.json({
        data: await getSiteRequests().olderDone(
          sitePlaceOf(req),
          me,
          cursor,
          limit ?? SITE_DONE_PAGE,
          viewerOf(res),
        ),
      });
    } catch (error) {
      if (error instanceof SiteCursorError)
        throw new HttpError(400, 'BAD_REQUEST', 'Invalid cursor.', undefined, { cause: error });
      throw error;
    }
  },
);

async function limited<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof SiteLimitReached)
      throw new SiteError(
        'LIMIT_REACHED',
        undefined,
        { retryAt: error.retryAt.toISOString() },
        { cause: error },
      );
    throw error;
  }
}

siteProductRouter.get(
  `${PLACE}/requests/similar`,
  validate({ query: siteSimilarQuerySchema }),
  async (req, res) => {
    const { text } = req.query as SiteSimilarQuery;
    const me = siteCallerOf(req).person.id;
    const similar = await limited(() =>
      getSiteSimilar().similar(sitePlaceOf(req), me, text, viewerOf(res)),
    );
    res.json({ data: { similar } });
  },
);

siteProductRouter.post(
  `${PLACE}/requests/related`,
  validate({ body: siteRelatedBodySchema }),
  async (req, res) => {
    const { ids } = req.body as SiteRelatedBody;
    const me = siteCallerOf(req).person.id;
    const related = await limited(() =>
      getSiteSimilar().related(sitePlaceOf(req), me, ids, viewerOf(res)),
    );
    res.json({ data: { related } });
  },
);

siteProductRouter.get(`${PLACE}/requests/:id`, async (req, res) => {
  const params = idParams.safeParse(req.params);
  if (!params.success) throw notFound();
  const me = siteCallerOf(req).person.id;
  const place = sitePlaceOf(req);
  const data = await getSiteRequests().one(place, me, params.data.id, viewerOf(res));
  if (!data) throw notFound();
  const controls = (await place.canControl())
    ? await getRequestControls().of(place, params.data.id, viewerOf(res))
    : null;
  res.json({ data: controls === null ? data : { ...data, controls } });
});

siteProductRouter.get(`${PLACE}/requests/:id/workflow`, async (req, res) => {
  const params = idParams.safeParse(req.params);
  if (!params.success) throw notFound();
  const me = siteCallerOf(req).person.id;
  const data = await getSiteRequests().workflow(
    sitePlaceOf(req),
    me,
    params.data.id,
    viewerOf(res),
  );
  if (!data) throw notFound();
  res.json({ data });
});

siteProductRouter.get(`${PLACE}/requests/:id/review`, async (req, res) => {
  const params = idParams.safeParse(req.params);
  if (!params.success) throw notFound();
  try {
    const reviews = await getSiteIntakeReview().of(
      sitePlaceOf(req),
      { personId: siteCallerOf(req).person.id },
      params.data.id,
      viewerOf(res),
    );
    res.json({ data: { reviews } });
  } catch (error) {
    if (error instanceof SiteWriteRefused && error.code === 'NOT_FOUND') throw notFound();
    throw error;
  }
});

siteProductRouter.get(`${PLACE}/progress/stations`, (_req, res) => {
  res.json({ data: { stations: getRequestProgress().stations() } });
});

siteProductRouter.get(
  `${PLACE}/events`,
  validate({ query: siteEventsQuerySchema }),
  async (req, res) => {
    const { after, wait } = req.query as SiteEventsQuery;
    const events = getSiteEvents();
    const place = sitePlaceOf(req);
    const scope = await events.scope(place, siteCallerOf(req).person.id, await place.canControl());
    const missed = events.read(scope, after ?? null);
    if (wait === '0') {
      res.json({ data: { ...missed, events: missed.events.map(({ event }) => event) } });
      return;
    }
    const listening: { stop: (() => void) | null } = { stop: null };
    const stream = getSiteStreams().start(res, {
      check: siteStreamCheck(req, 'work.view'),
      cursor: () => events.cursor(),
      closed: () => {
        listening.stop?.();
      },
    });
    stream.send(
      missed.reread
        ? { kind: 'reread', cursor: missed.cursor }
        : { kind: 'heartbeat', cursor: after ?? missed.cursor },
    );
    for (const { event, cursor } of missed.events) stream.send({ kind: 'event', event, cursor });
    listening.stop = events.listen(scope, (event, cursor) => {
      stream.send({ kind: 'event', event, cursor });
    });
  },
);

siteProductRouter.get(`${PLACE}/files/:id`, async (req, res) => {
  const params = idParams.safeParse(req.params);
  if (!params.success) throw notFound();
  const me = siteCallerOf(req).person.id;
  const found = await getSiteRequests().file(sitePlaceOf(req), me, params.data.id, viewerOf(res));
  if (!found) throw notFound();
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
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).end(content);
});
