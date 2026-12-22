// A work item's change requests (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d), mounted at `/api/work-items` before the work item routes: their
// `/:id` would take `/by-change-requests` otherwise.
//
// - `GET /by-change-requests?ids=` (or `POST` with the ids in the body, for
//   a page of 500) and `GET /by-change-request/:crId`: the work item of each
//   CR, for the Change requests tab and a CR's page
// - `GET /:id/change-requests?customerId=`: its links with their summaries
//   (one read of the CR workflow's), the lines no CR covers, an Epic's plan,
//   and whether it may be marked done
// - `GET /:id/change-requests/search?customerId=&q=`: the CRs of its
//   repositories a person may link
// - `POST /:id/change-requests/link` and `…/unlink`: a person's link
// - `POST /:id/convert-to-epic`: Make it an Epic, the one kind change
// - the chain (stage 4, 7a): `GET /:id/order`, `PUT|DELETE
//   /change-requests/:crId/after/:afterId`, `PUT|DELETE /:id/after/:afterWorkItemId`,
//   and `POST /change-requests/:crId/start`, every start of a draft (`startLinked`)
//
// Mark done is the status route's: the pane offers it, nothing sets it.
// Every route carries `customerId` except the two by CR, which a CR's page
// asks without knowing the customer; it is a filter, not access control.

import {
  byChangeRequestsBodySchema,
  byChangeRequestsQuerySchema,
  type ConvertToEpicBody,
  changeRequestOrderParamsSchema,
  changeRequestSearchQuerySchema,
  convertToEpicBodySchema,
  idParamSchema,
  type LinkChangeRequestBody,
  type LinkedWorkItem as LinkedWorkItemWire,
  linkChangeRequestBodySchema,
  orderQuerySchema,
  type PutOrderBody,
  putOrderBodySchema,
  type StartLinkedQuery,
  startLinkedParamsSchema,
  startLinkedQuerySchema,
  type UnlinkChangeRequestBody,
  unlinkChangeRequestBodySchema,
  workItemCustomerQuerySchema,
  workItemOrderParamsSchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import { z } from 'zod';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { LinkedWorkItem } from '../../core/ports/WorkItemChangeRequests.port.js';
import { getWorkItemChangeRequests } from '../../core/ports/WorkItemChangeRequests.port.js';
import { convertToEpic } from '../../core/work-items/convert-to-epic.js';
import { WorkItemNotFoundError } from '../../core/work-items/errors.js';
import {
  orderOf,
  putChangeRequestOrder,
  putWorkItemOrder,
  removeChangeRequestOrder,
  removeWorkItemOrder,
} from '../../core/work-items/order-service.js';
import {
  type ChangeRequestsOfWorkItem,
  changeRequestsOf,
  linkByHand,
  searchLinkable,
  unlinkByHand,
  workItemsOfChangeRequests,
} from '../../core/work-items/work-item-change-requests.js';
import { orHttp } from './http-errors.js';
import { serialiseChangeRequestsView, serialiseOrderView, wireWorkItem } from './serialise.js';

export const workItemChangeRequestsRouter: ExpressRouter = Router();

const crIdParamSchema = z.object({ crId: z.uuid() });

function linkedOf(item: LinkedWorkItem): LinkedWorkItemWire {
  return { ...item };
}

async function linkResponse(view: ChangeRequestsOfWorkItem) {
  return {
    data: {
      workItem: await wireWorkItem(view.workItem),
      changeRequests: serialiseChangeRequestsView(view),
    },
  };
}

// ── the work item of a CR ───────────────────────────────────────────────────

async function byChangeRequests(ids: readonly string[], viewer: Viewer) {
  const found = await workItemsOfChangeRequests(ids, viewer);
  return { data: Object.fromEntries([...found].map(([crId, item]) => [crId, linkedOf(item)])) };
}

workItemChangeRequestsRouter.get(
  '/by-change-requests',
  validate({ query: byChangeRequestsQuerySchema }),
  async (req, res) => {
    const { ids } = req.query as unknown as { ids: string[] };
    res.json(await byChangeRequests(ids, viewerOf(res)));
  },
);

// The same read with the ids in the body: 500 ids do not fit in a request
// line under Node's 16 KB header limit, so a page that large posts them.
workItemChangeRequestsRouter.post(
  '/by-change-requests',
  validate({ body: byChangeRequestsBodySchema }),
  async (req, res) => {
    const { ids } = req.body as { ids: string[] };
    res.json(await byChangeRequests(ids, viewerOf(res)));
  },
);

workItemChangeRequestsRouter.get(
  '/by-change-request/:crId',
  validate({ params: crIdParamSchema }),
  async (req, res) => {
    const { crId } = req.params as { crId: string };
    const found = await workItemsOfChangeRequests([crId], viewerOf(res));
    const item = found.get(crId);
    res.json({ data: item === undefined ? null : linkedOf(item) });
  },
);

// ── a work item's change requests ───────────────────────────────────────────

workItemChangeRequestsRouter.get(
  '/:id/change-requests',
  validate({ params: idParamSchema, query: workItemCustomerQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    const view = await orHttp(() => changeRequestsOf(customerId, id, viewerOf(res)));
    res.json({ data: serialiseChangeRequestsView(view) });
  },
);

workItemChangeRequestsRouter.get(
  '/:id/change-requests/search',
  validate({ params: idParamSchema, query: changeRequestSearchQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId, q, scope } = req.query as unknown as {
      customerId: string;
      q: string;
      scope: 'work_item' | 'customer';
    };
    const found = await orHttp(() => searchLinkable(customerId, id, q, viewerOf(res), scope));
    res.json({
      data: found.map(({ summary, workItem }) => ({
        ...summary,
        workItem:
          workItem === null
            ? null
            : {
                id: workItem.id,
                kind: workItem.kind,
                number: workItem.number,
                displayNumber: workItem.displayNumber,
                title: workItem.title,
                status: workItem.status,
              },
      })),
    });
  },
);

workItemChangeRequestsRouter.post(
  '/:id/change-requests/link',
  validate({ params: idParamSchema, body: linkChangeRequestBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as LinkChangeRequestBody;
    const view = await orHttp(() =>
      linkByHand(
        body.customerId,
        id,
        {
          changeRequestId: body.changeRequestId,
          covers: body.covers,
          after: body.after,
          expectedUpdatedAt: new Date(body.updatedAt),
        },
        viewerOf(res),
      ),
    );
    res.json(await linkResponse(view));
  },
);

workItemChangeRequestsRouter.post(
  '/:id/change-requests/unlink',
  validate({ params: idParamSchema, body: unlinkChangeRequestBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as UnlinkChangeRequestBody;
    const view = await orHttp(() =>
      unlinkByHand(body.customerId, id, body.changeRequestId, viewerOf(res)),
    );
    res.json(await linkResponse(view));
  },
);

// ── Make it an Epic ─────────────────────────────────────────────────────────

workItemChangeRequestsRouter.post(
  '/:id/convert-to-epic',
  validate({ params: idParamSchema, body: convertToEpicBodySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const body = req.body as ConvertToEpicBody;
    const epic = await orHttp(() =>
      convertToEpic(body.customerId, id, body.projectIds, new Date(body.updatedAt), viewerOf(res)),
    );
    res.json({ data: await wireWorkItem(epic) });
  },
);

// ── the chain (stage 4, 7a) ─────────────────────────────────────────────────

async function orderResponse(customerId: string, workItemId: string, viewer: Viewer) {
  return { data: serialiseOrderView(await orHttp(() => orderOf(customerId, workItemId, viewer))) };
}

workItemChangeRequestsRouter.get(
  '/:id/order',
  validate({ params: idParamSchema, query: orderQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    res.json(await orderResponse(customerId, id, viewerOf(res)));
  },
);

// Add, or edit the note: answers with the later one's work item's order.
workItemChangeRequestsRouter.put(
  '/change-requests/:crId/after/:afterId',
  validate({ params: changeRequestOrderParamsSchema, body: putOrderBodySchema }),
  async (req, res) => {
    const { crId, afterId } = req.params as { crId: string; afterId: string };
    const body = req.body as PutOrderBody;
    await orHttp(() =>
      putChangeRequestOrder(body.customerId, crId, afterId, body.note, actorOf(req), viewerOf(res)),
    );
    const owners = await workItemsOfChangeRequests([crId], viewerOf(res));
    const owner = owners.get(crId);
    res.json(
      owner === undefined
        ? { data: null }
        : await orderResponse(body.customerId, owner.id, viewerOf(res)),
    );
  },
);

workItemChangeRequestsRouter.delete(
  '/change-requests/:crId/after/:afterId',
  validate({ params: changeRequestOrderParamsSchema, query: orderQuerySchema }),
  async (req, res) => {
    const { crId, afterId } = req.params as { crId: string; afterId: string };
    const { customerId } = req.query as unknown as { customerId: string };
    await orHttp(() => removeChangeRequestOrder(customerId, crId, afterId, viewerOf(res)));
    res.status(204).send();
  },
);

workItemChangeRequestsRouter.put(
  '/:id/after/:afterWorkItemId',
  validate({ params: workItemOrderParamsSchema, body: putOrderBodySchema }),
  async (req, res) => {
    const { id, afterWorkItemId } = req.params as { id: string; afterWorkItemId: string };
    const body = req.body as PutOrderBody;
    await orHttp(() =>
      putWorkItemOrder(
        body.customerId,
        id,
        afterWorkItemId,
        body.note,
        actorOf(req),
        viewerOf(res),
      ),
    );
    res.json(await orderResponse(body.customerId, id, viewerOf(res)));
  },
);

workItemChangeRequestsRouter.delete(
  '/:id/after/:afterWorkItemId',
  validate({ params: workItemOrderParamsSchema, query: orderQuerySchema }),
  async (req, res) => {
    const { id, afterWorkItemId } = req.params as { id: string; afterWorkItemId: string };
    const { customerId } = req.query as unknown as { customerId: string };
    await orHttp(() => removeWorkItemOrder(customerId, id, afterWorkItemId, viewerOf(res)));
    res.status(204).send();
  },
);

// Every start of a draft with a work item: the pane's Start and Start anyway, the Dashboard's.
// A change request of another customer's work item is not found.
workItemChangeRequestsRouter.post(
  '/change-requests/:crId/start',
  validate({ params: startLinkedParamsSchema, query: startLinkedQuerySchema }),
  async (req, res) => {
    const { crId } = req.params as { crId: string };
    const body = req.query as unknown as StartLinkedQuery;
    const started = await orHttp(async () => {
      const owners = await workItemsOfChangeRequests([crId], viewerOf(res));
      const owner = owners.get(crId);
      if (owner?.customerId !== body.customerId) throw new WorkItemNotFoundError(crId);
      return getWorkItemChangeRequests().startLinked(
        crId,
        {
          by: actorOf(req),
          anyway: body.anyway,
        },
        viewerOf(res),
      );
    });
    res.status(202).json(started);
  },
);
