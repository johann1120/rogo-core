import { randomUUID } from 'node:crypto';
// Work items: add, read, change, set the status of, and delete one
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1), mounted at
// `/api/work-items`.
//
// Every route carries `customerId`, in the body or the query, and finds a work
// item only within that customer. For a person it is a filter, not access
// control (R45 is later). A system (stage 4, 11) reaches only create, the list and read, for its
// own customer (`allowsSystems()`), and reads every work item of it, whoever filed it
// (_plans/cr-retro/improvement-bot.md, 3.2): a bot that files cannot avoid duplicates otherwise.
//
// Every write carries the `updatedAt` it started from; an older one gets 409
// STALE with the current work item, and nothing is overwritten.
//
// A work item's change requests, Make it an Epic and the work item of a CR
// are `change-requests.routes.ts`'s (stage 2, chunk 4d), mounted first.
//
// `GET /:id/customer` alone takes no `customerId`: it answers whose a work item is, so that its
// link (`/work-items/open/<id>` on the web) opens it under that customer. Persons only, by the
// default deny, as `GET /api/work-item-proposals/:id/customer`.

import {
  idParamSchema,
  schemaIssueList,
  type WorkItemListQuery,
  type WorkItemProblem,
  type WorkItemStatusBody,
  workItemCustomerQuerySchema,
  workItemInputSchema,
  workItemListQuerySchema,
  workItemStatusBodySchema,
  workItemUpdateBodySchema,
} from '@rogo/api-schemas';
import { type Router as ExpressRouter, Router } from 'express';
import type { ZodError } from 'zod';
import { actorOf } from '../../../platform/features/middleware/actor.js';
import { allowsSystems } from '../../../platform/features/middleware/systems.js';
import { validate } from '../../../platform/features/middleware/validate.js';
import { viewerOf } from '../../../platform/features/middleware/viewer.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { getWorkItemCreator } from '../../core/ports/WorkItemCreator.port.js';
import { attachmentIdsOf } from '../../core/work-items/attachments.js';
import { displayNumber, kindRules, parseWorkItemNumber } from '../../core/work-items/kinds.js';
import { getWorkItemStore } from '../../core/work-items/ports/WorkItemStore.port.js';
import { readRuleInput, validateWorkItem } from '../../core/work-items/validation.js';
import { withClientOfCustomer } from '../../core/work-items/work-item-creator.js';
import {
  deleteWorkItem,
  getWorkItem,
  setWorkItemStatus,
  updateWorkItem,
} from '../../core/work-items/work-item-service.js';
import { orHttp, problemsError } from './http-errors.js';
import { expandAreaFilter, listResponseOf, storeQueryOf } from './list-view.js';
import { wireWorkItem } from './serialise.js';

export const workItemsRouter: ExpressRouter = Router();

// A work item read or saved alone carries its files' ids (_plans/target-chat-and-attachments.md,
// 2.4): what the pane's draft starts from.
async function withAttachments<T extends { id: string }>(
  wire: T,
): Promise<T & { attachmentIds: string[] }> {
  return { ...wire, attachmentIds: await attachmentIdsOf(wire.id) };
}

// ── errors ──────────────────────────────────────────────────────────────────

function problemsOf(error: ZodError): WorkItemProblem[] {
  return schemaIssueList(error, { root: '' }).map(({ path, message }) => ({
    field: path,
    message,
  }));
}

// A body the schema refused still gets its rule problems beside the shape
// problems, so the form shows everything wrong at once.
function refusedBody(error: ZodError, body: unknown): HttpError {
  const kind = workItemInputSchema.options
    .map((o) => o.shape.kind.value)
    .find((k) => (body as { kind?: unknown } | null)?.kind === k);
  const shape = problemsOf(error);
  const rules = kind === undefined ? [] : validateWorkItem(readRuleInput(body), kindRules(kind));
  const fields = new Set(shape.map((p) => p.field));
  return problemsError([...shape, ...rules.filter((p) => !fields.has(p.field))], error);
}

// ── routes ──────────────────────────────────────────────────────────────────

// The list: filters, the grouping by kind with each Initiative's Epics under
// it, the roll-ups, the counts for the filter menus, and the names (chunk 3).
workItemsRouter.get(
  '/',
  allowsSystems(),
  validate({ query: workItemListQuerySchema }),
  async (req, res) => {
    const query = req.query as unknown as WorkItemListQuery;
    const areas =
      query.functionalArea === undefined
        ? undefined
        : await expandAreaFilter(query.functionalArea, viewerOf(res));
    const page = await getWorkItemStore().list(storeQueryOf(query, areas), viewerOf(res));
    res.json(await listResponseOf(query.customerId, page, viewerOf(res)));
  },
);

// Created as whoever is calling, through the published port (stage 4, 11). A
// system names only its customer: its client is the customer's.
workItemsRouter.post('/', allowsSystems(), async (req, res) => {
  const actor = actorOf(req);
  const body: unknown = actor.kind === 'system' ? await withClientOfCustomer(req.body) : req.body;
  const parsed = workItemInputSchema.safeParse(body);
  if (!parsed.success) throw refusedBody(parsed.error, body);
  const created = await orHttp(() =>
    getWorkItemCreator().create(parsed.data, actor, randomUUID(), viewerOf(res)),
  );
  const { workItem } = await orHttp(() =>
    getWorkItem(created.customerId, created.id, viewerOf(res)),
  );
  res.status(201).json({ data: await withAttachments(await wireWorkItem(workItem)) });
});

// A work item by the number a person reads (`B-17`, `#17`, `17`): what a link
// to `/work-items?item=B-17` resolves through.
workItemsRouter.get(
  '/by-number/:number',
  validate({ query: workItemCustomerQuerySchema }),
  async (req, res) => {
    const { number } = req.params as { number: string };
    const { customerId } = req.query as unknown as { customerId: string };
    const parsed = parseWorkItemNumber(number);
    if (parsed === null) throw new HttpError(404, 'NOT_FOUND', `No work item ${number}`);
    const page = await getWorkItemStore().list({ customerId, q: String(parsed) }, viewerOf(res));
    const row = page.rows.find((r) => !r.context && r.number === parsed);
    if (row === undefined) throw new HttpError(404, 'NOT_FOUND', `No work item ${number}`);
    const { workItem, epics } = await orHttp(() => getWorkItem(customerId, row.id, viewerOf(res)));
    res.json({ data: await withAttachments(await wireWorkItem(workItem, epics)) });
  },
);

// The customer a work item belongs to and the number a person reads it by — what its link opens
// the Work Items screen under (_plans/work-tracking-agent-interface.md, 1.5). Mounted before
// `/:id`. People are not scoped to customers yet (R45), so there is no per-person check to make.
workItemsRouter.get('/:id/customer', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const owner = await getWorkItemStore().ownerOf(id);
  if (owner === null) throw new HttpError(404, 'NOT_FOUND', `No work item ${id}`);
  res.json({
    data: {
      customerId: owner.customerId,
      displayNumber: displayNumber(owner.kind, owner.number),
    },
  });
});

// A system reads any work item of its own customer.
workItemsRouter.get(
  '/:id',
  allowsSystems(),
  validate({ params: idParamSchema, query: workItemCustomerQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    const { workItem, epics } = await orHttp(() => getWorkItem(customerId, id, viewerOf(res)));
    res.json({ data: await withAttachments(await wireWorkItem(workItem, epics)) });
  },
);

workItemsRouter.patch('/:id', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const parsed = workItemUpdateBodySchema.safeParse(req.body);
  if (!parsed.success) throw refusedBody(parsed.error, req.body);
  const { updatedAt, ...input } = parsed.data;
  const updated = await orHttp(() => updateWorkItem(id, input, new Date(updatedAt), viewerOf(res)));
  res.json({ data: await withAttachments(await wireWorkItem(updated)) });
});

workItemsRouter.patch('/:id/status', validate({ params: idParamSchema }), async (req, res) => {
  const { id } = req.params as { id: string };
  const parsed = workItemStatusBodySchema.safeParse(req.body);
  if (!parsed.success) throw problemsError(problemsOf(parsed.error), parsed.error);
  const body: WorkItemStatusBody = parsed.data;
  const updated = await orHttp(() =>
    setWorkItemStatus(
      body.customerId,
      id,
      {
        status: body.status,
        cancelReason: body.cancelReason ?? null,
        duplicateOfId: body.duplicateOfId ?? null,
      },
      new Date(body.updatedAt),
      viewerOf(res),
    ),
  );
  res.json({ data: await withAttachments(await wireWorkItem(updated)) });
});

workItemsRouter.delete(
  '/:id',
  validate({ params: idParamSchema, query: workItemCustomerQuerySchema }),
  async (req, res) => {
    const { id } = req.params as { id: string };
    const { customerId } = req.query as unknown as { customerId: string };
    await orHttp(() => deleteWorkItem(customerId, id, viewerOf(res)));
    res.status(204).send();
  },
);
