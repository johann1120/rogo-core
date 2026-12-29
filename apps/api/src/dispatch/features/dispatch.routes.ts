// The Dispatcher's routes (_plans/initiatives-and-epics/detailed-design-stage4.md, 7c and 8),
// mounted at `/api/dispatch`.
//
// - `GET /?customerId=`: the report — what runs next, what is out of date, what overlaps, and
//   what the Dispatcher did
// - `GET /change-requests/:id/check?fresh=`: one change request's out-of-date finding, for the
//   inputs check above a waiting step (R16); `fresh` fetches its repository first
// - `POST /dismiss`: a person says "not now" to a finding, until its facts change
// - `PUT /settings`: the switch, Acts on its own: Off / On
// - `GET /permissions?customerId=`, `POST /permissions`, `DELETE /permissions/:id?customerId=`:
//   "these may run together" — the ones in force (not revoked, not lapsed, both still work), a
//   grant, a revoke (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.4)
// - `POST /released`: a person releases a completed change request whose pull request will not
//   merge — what waits for it starts as if its merge were seen
// - `POST /next-to-run` `{ customerId, mode }`: `next_to_run` (_plans/dispatcher-keeps-work-moving.md
//   4.1) — which held change request moves next and how (`read`), or moving it (`act`). The person
//   who sends the act is the approval it needs; the answer says what came of it (`acted`) or why
//   nothing was sent (`heldBy`, a chosen act that needs approval the service never sends alone).
//
// `customerId` is a filter, not access control, as on every route since stage 1.

import {
  type DismissBody,
  type DispatchSettingsBody,
  dismissBodySchema,
  dispatchQuerySchema,
  dispatchSettingsBodySchema,
  type GrantPermissionBody,
  grantPermissionBodySchema,
  idParamSchema,
  inputsCheckQuerySchema,
  type NextToRunBody,
  nextToRunBodySchema,
  type ReleaseUnmergedBody,
  releaseUnmergedBodySchema,
  revokePermissionParamsSchema,
  revokePermissionQuerySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { actorOf } from '../../platform/features/middleware/actor.js';
import { validate } from '../../platform/features/middleware/validate.js';
import { viewerOf } from '../../platform/features/middleware/viewer.js';
import type { Viewer } from '../../shared/core/domain/access-scope.js';
import { actorId } from '../../shared/core/domain/actor.js';
import { HttpError } from '../../shared/features/_shared/httpErrors.js';
import {
  DispatchNotFoundError,
  DispatchRefusedError,
  getDispatchService,
  PermissionRefusedError,
} from '../core/DispatchService.js';
import { getNextToRun } from '../core/ports/NextToRun.port.js';
import { nextToRunOffers, withFindingOffers } from './next-actions/finding-subject.js';
import { nextToRunWire } from './next-to-run-wire.js';
import { permissionWire } from './permissions.js';

export const dispatchRouter: ExpressRouter = Router();

dispatchRouter.get('/', validate({ query: dispatchQuerySchema }), async (req, res) => {
  const { customerId } = req.query as unknown as { customerId: string };
  res.json({
    data: withFindingOffers(await getDispatchService().report(customerId, viewerOf(res))),
  });
});

dispatchRouter.get(
  '/change-requests/:id/check',
  validate({ params: idParamSchema, query: inputsCheckQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { fresh } = req.query as unknown as { fresh: boolean };
    try {
      res.json({ data: await getDispatchService().check(id, fresh, viewerOf(res)) });
    } catch (error) {
      if (error instanceof DispatchNotFoundError)
        throw new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
      throw error;
    }
  },
);

dispatchRouter.post('/dismiss', validate({ body: dismissBodySchema }), async (req, res) => {
  const body = req.body as DismissBody;
  await getDispatchService().dismiss(body.customerId, body.findingKey, actorId(actorOf(req)));
  res.status(204).send();
});

export async function setDispatchActs(body: DispatchSettingsBody, by: string, viewer: Viewer) {
  const service = getDispatchService();
  await service.setActs(body.customerId, body.acts, by);
  return withFindingOffers(await service.report(body.customerId, viewer));
}

dispatchRouter.put(
  '/settings',
  validate({ body: dispatchSettingsBodySchema }),
  async (req, res) => {
    const body = req.body as DispatchSettingsBody;
    res.json({ data: await setDispatchActs(body, actorId(actorOf(req)), viewerOf(res)) });
  },
);

dispatchRouter.get('/permissions', validate({ query: dispatchQuerySchema }), async (req, res) => {
  const { customerId } = req.query as unknown as { customerId: string };
  const permissions = await getDispatchService().permissionsInForce(customerId, viewerOf(res));
  res.json({ data: permissions.map((p) => permissionWire(p)) });
});

export async function releaseUnmerged(body: ReleaseUnmergedBody, viewer: Viewer): Promise<void> {
  try {
    await getDispatchService().releaseUnmerged(body.customerId, body.changeRequestId, viewer);
  } catch (error) {
    if (error instanceof DispatchNotFoundError)
      throw new HttpError(404, 'NOT_FOUND', error.message, undefined, { cause: error });
    if (error instanceof DispatchRefusedError) {
      throw new HttpError(409, error.code, error.message, undefined, {
        retriable: false,
        cause: error,
      });
    }
    throw error;
  }
}

dispatchRouter.post(
  '/released',
  validate({ body: releaseUnmergedBodySchema }),
  async (req, res) => {
    await releaseUnmerged(req.body as ReleaseUnmergedBody, viewerOf(res));
    res.status(204).send();
  },
);

dispatchRouter.post('/next-to-run', validate({ body: nextToRunBodySchema }), async (req, res) => {
  const body = req.body as NextToRunBody;
  // A person sending the act from the page approves it themselves (as `unblock_cr`'s route).
  const by = actorId(actorOf(req));
  const result = await getNextToRun().run(
    body.customerId,
    {
      mode: body.mode,
      by,
      ...(body.mode === 'act' && { approvedBy: by }),
    },
    viewerOf(res),
  );
  const wire = nextToRunWire(result);
  res.json({ data: body.mode === 'read' ? { ...wire, offers: nextToRunOffers(result) } : wire });
});

dispatchRouter.post(
  '/permissions',
  validate({ body: grantPermissionBodySchema }),
  async (req, res) => {
    const body = req.body as GrantPermissionBody;
    try {
      // A permission changes what the report says: the service has its next read read again,
      // and the page told.
      const { permission } = await getDispatchService().grant(
        body,
        actorId(actorOf(req)),
        viewerOf(res),
      );
      res.status(201).json({ data: permissionWire(permission) });
    } catch (error) {
      if (error instanceof PermissionRefusedError) {
        throw new HttpError(
          error.refusal === 'NOT_FOUND' ? 404 : 409,
          error.refusal,
          error.message,
          undefined,
          { retriable: false, cause: error },
        );
      }
      throw error;
    }
  },
);

dispatchRouter.delete(
  '/permissions/:id',
  validate({ params: revokePermissionParamsSchema, query: revokePermissionQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    const revoked = await getDispatchService().revoke(customerId, id, actorId(actorOf(req)));
    if (revoked === 'absent') {
      throw new HttpError(404, 'NOT_FOUND', `No live permission ${id} in customer ${customerId}`);
    }
    res.status(204).send();
  },
);
