import {
  SITE_REQUEST_ACTS,
  type SiteControlBody,
  type SiteWorkPolicyBody,
  type SiteWorkProposalAcceptBody,
  type SiteWorkProposalDeclineBody,
  type SiteWorkProposalRetryBody,
  siteControlBodySchema,
  siteWorkPolicyBodySchema,
  siteWorkProposalAcceptBodySchema,
  siteWorkProposalDeclineBodySchema,
  siteWorkProposalRetryBodySchema,
} from '@rogo/site-api';
import { type Router as ExpressRouter, type Request, Router } from 'express';
import { z } from 'zod';
import { siteCallerOf } from '../../../platform/features/middleware/site-caller.js';
import { sitePlaceOf } from '../../../platform/features/middleware/site-decision.js';
import { SiteError } from '../../../platform/features/middleware/site-errors.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { getRequestControls } from '../../core/site/request-controls.js';
import { getSiteWorkPolicies } from '../../core/site/site-work-policy.js';
import { getSiteWorkProposals } from '../../core/site/site-work-proposals.js';
import type { SiteWriter } from '../../core/site/site-writes.js';
import { siteWrite } from './site-write-errors.js';

export const siteControlsRouter: ExpressRouter = Router();

const PLACE = '/products/:productId';
const idParams = z.object({ productId: z.string(), id: z.uuid() });

function writerOf(req: Request): SiteWriter {
  const caller = siteCallerOf(req);
  return { actor: caller.actor, personId: caller.person.id, siteId: caller.site.id };
}

siteControlsRouter.get(`${PLACE}/work-policy`, async (req, res) => {
  res.json({ data: await getSiteWorkPolicies().read(sitePlaceOf(req)) });
});

siteControlsRouter.put(
  `${PLACE}/work-policy`,
  validate({ body: siteWorkPolicyBodySchema }),
  async (req, res) => {
    const body = req.body as SiteWorkPolicyBody;
    const data = await siteWrite(() =>
      getSiteWorkPolicies().write(sitePlaceOf(req), writerOf(req), body),
    );
    res.json({ data });
  },
);

for (const act of SITE_REQUEST_ACTS)
  siteControlsRouter.post(
    `${PLACE}/requests/:id/${act}`,
    validate({ body: siteControlBodySchema }),
    async (req, res) => {
      const params = idParams.safeParse(req.params);
      if (!params.success) throw new SiteError('NOT_FOUND');
      const body = req.body as SiteControlBody;
      const data = await siteWrite(() =>
        getRequestControls().act(
          sitePlaceOf(req),
          writerOf(req),
          params.data.id,
          act,
          body,
          viewerOf(res),
        ),
      );
      res.json({ data });
    },
  );

siteControlsRouter.get(`${PLACE}/work-proposals`, async (req, res) => {
  res.json({
    data: { proposals: await getSiteWorkProposals().list(sitePlaceOf(req), viewerOf(res)) },
  });
});

function proposalId(req: Request): string {
  const params = idParams.safeParse(req.params);
  if (!params.success) throw new SiteError('NOT_FOUND');
  return params.data.id;
}

siteControlsRouter.post(
  `${PLACE}/work-proposals/:id/accept`,
  validate({ body: siteWorkProposalAcceptBodySchema }),
  async (req, res) => {
    const id = proposalId(req);
    const body = req.body as SiteWorkProposalAcceptBody;
    const data = await siteWrite(() =>
      getSiteWorkProposals().accept(sitePlaceOf(req), writerOf(req), id, body, viewerOf(res)),
    );
    res.json({ data });
  },
);

siteControlsRouter.post(
  `${PLACE}/work-proposals/:id/decline`,
  validate({ body: siteWorkProposalDeclineBodySchema }),
  async (req, res) => {
    const id = proposalId(req);
    const body = req.body as SiteWorkProposalDeclineBody;
    const data = await siteWrite(() =>
      getSiteWorkProposals().decline(sitePlaceOf(req), writerOf(req), id, body, viewerOf(res)),
    );
    res.json({ data });
  },
);

siteControlsRouter.post(
  `${PLACE}/work-proposals/:id/file`,
  validate({ body: siteWorkProposalRetryBodySchema }),
  async (req, res) => {
    const id = proposalId(req);
    const body = req.body as SiteWorkProposalRetryBody;
    const data = await siteWrite(() =>
      getSiteWorkProposals().retry(sitePlaceOf(req), writerOf(req), id, body, viewerOf(res)),
    );
    res.json({ data });
  },
);
