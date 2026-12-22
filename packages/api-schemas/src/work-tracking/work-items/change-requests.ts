import { z } from 'zod';

import { changeRequestSummarySchema } from './change-request-summary.js';
import { changeRequestReadinessSchema } from './order.js';
import { workItemKindSchema, workItemRefSchema, workItemSchema } from './work-item.js';

// A work item's change requests (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4d): the links the work items feature keeps, an Epic's plan, and the
// routes that read and change them. The CRs themselves are the CR workflow's;
// the work items feature reads their summaries through its published port and
// hands them on, so the web composes one view.

// A "Done when" line by its position: `DW1`, a Bug's What should happen first.
// An edit renumbers every line after it, so a link keeps the text too.
export const doneWhenIdSchema = z.string().regex(/^DW[1-9]\d{0,3}$/, 'A line is DW1, DW2, …');

export const doneWhenLineSchema = z.object({ id: doneWhenIdSchema, text: z.string() });
export type DoneWhenLine = z.infer<typeof doneWhenLineSchema>;

// Who made a link or a plan version: change request intake and its intake,
// or a person by hand (`manual`, no id).
export const linkSourceSchema = z.object({
  feature: z.string().min(1).max(40),
  id: z.uuid().nullable(),
});
export type LinkSource = z.infer<typeof linkSourceSchema>;

// One CR of a work item, in the work item's order.
export const workItemChangeRequestLinkSchema = z.object({
  changeRequestId: z.uuid(),
  repositoryId: z.uuid(),
  // The next free one of the work item when it was linked; 1 is the first.
  position: z.number().int().positive(),
  // The "Done when" lines it delivers, as written when it was linked.
  covers: z.array(doneWhenLineSchema),
  // The CRs it comes after, in any work item (stage 4, 7a: `change_request_order`).
  after: z.array(z.uuid()),
  source: linkSourceSchema,
  createdAt: z.string(),
});
export type WorkItemChangeRequestLink = z.infer<typeof workItemChangeRequestLinkSchema>;

// An Epic's plan as the work items feature keeps it. It reads the waves only
// (what runs when); the rest of the plan is change request intake's
// (`epicPlanSchema`, chunk 4e) and is kept as it was written. In a stored
// plan the waves name CR ids, not the proposal's keys.
export const epicPlanWaveSchema = z.object({
  changeRequests: z.array(z.string()).min(1),
  why: z.string().max(300),
});
export type EpicPlanWave = z.infer<typeof epicPlanWaveSchema>;

export const storedEpicPlanSchema = z.looseObject({ waves: z.array(epicPlanWaveSchema) });
export type StoredEpicPlan = z.infer<typeof storedEpicPlanSchema>;

export const epicPlanVersionSchema = z.object({
  version: z.number().int().positive(),
  plan: storedEpicPlanSchema,
  source: linkSourceSchema,
  createdAt: z.string(),
});
export type EpicPlanVersion = z.infer<typeof epicPlanVersionSchema>;

// ── `GET /api/work-items/:id/change-requests?customerId=` ──────────────────

// A link with its CR's summary and whether its turn has come. A link whose CR
// no longer exists is left out.
export const workItemChangeRequestSchema = workItemChangeRequestLinkSchema.extend({
  summary: changeRequestSummarySchema,
  readiness: changeRequestReadinessSchema,
});
export type WorkItemChangeRequest = z.infer<typeof workItemChangeRequestSchema>;

export const workItemChangeRequestsViewSchema = z.object({
  changeRequests: z.array(workItemChangeRequestSchema),
  // Every "Done when" line, numbered: what a hand link picks from.
  doneWhen: z.array(doneWhenLineSchema),
  // The lines no change request covers. Empty until it has one: before that
  // every line is uncovered, which says nothing.
  uncovered: z.array(doneWhenLineSchema),
  // An Epic's plan, its latest version; null on any other kind.
  plan: epicPlanVersionSchema.nullable(),
  // Every change request is closed, at least one completed, and the work item
  // is still open: the pane offers Mark done. It is never set on its own.
  readyToClose: z.boolean(),
});
export type WorkItemChangeRequestsView = z.infer<typeof workItemChangeRequestsViewSchema>;

// ── linking by hand ────────────────────────────────────────────────────────

// `POST /api/work-items/:id/change-requests/link`
export const linkChangeRequestBodySchema = z.object({
  customerId: z.uuid(),
  changeRequestId: z.uuid(),
  // The "Done when" lines it delivers.
  covers: z.array(doneWhenIdSchema).max(200).default([]),
  // On an Epic, the CRs it comes after. Left out: every CR of the plan's last
  // wave, or the CRs nothing comes after when it has no plan.
  after: z.array(z.uuid()).max(200).optional(),
  updatedAt: z.iso.datetime(),
});
export type LinkChangeRequestBody = z.infer<typeof linkChangeRequestBodySchema>;

// `POST /api/work-items/:id/change-requests/unlink`: a link made by hand only.
export const unlinkChangeRequestBodySchema = z.object({
  customerId: z.uuid(),
  changeRequestId: z.uuid(),
});
export type UnlinkChangeRequestBody = z.infer<typeof unlinkChangeRequestBodySchema>;

// Both answer with the work item as it now is (a link may have moved it to In
// Progress) and its change requests.
export const workItemLinkResponseSchema = z.object({
  workItem: workItemSchema,
  changeRequests: workItemChangeRequestsViewSchema,
});
export type WorkItemLinkResponse = z.infer<typeof workItemLinkResponseSchema>;

// `GET /api/work-items/:id/change-requests/search?customerId=&q=`: CRs of the
// work item's product's repositories a hand link may pick, by number or by words.
export const changeRequestSearchQuerySchema = z.object({
  customerId: z.uuid(),
  q: z.string().trim().max(200).default(''),
  // `customer`: every repository of the customer, for what a change request comes after
  // (stage 4, 7a: CR-9 of Bug B-7 from Epic E-3). `work_item`: its own repositories, for a link.
  scope: z.enum(['work_item', 'customer']).default('work_item'),
});
export const changeRequestSearchResponseSchema = z.object({
  data: z.array(
    changeRequestSummarySchema.extend({
      // The work item it is linked to already, if any: it cannot be linked again.
      workItem: workItemRefSchema.nullable(),
    }),
  ),
});
export type ChangeRequestSearchResult = z.infer<
  typeof changeRequestSearchResponseSchema
>['data'][number];

// ── Make it an Epic ────────────────────────────────────────────────────────

// `POST /api/work-items/:id/convert-to-epic`
export const convertToEpicBodySchema = z.object({
  customerId: z.uuid(),
  // The projects to add: those of the repositories intake named that it lacks.
  projectIds: z.array(z.uuid()).max(50).default([]),
  updatedAt: z.iso.datetime(),
});
export type ConvertToEpicBody = z.infer<typeof convertToEpicBodySchema>;

// ── the work item of a CR ──────────────────────────────────────────────────

// A work item as a CR's page and the Change requests tab name it.
export const linkedWorkItemSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  kind: workItemKindSchema,
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  status: workItemRefSchema.shape.status,
});
export type LinkedWorkItem = z.infer<typeof linkedWorkItemSchema>;

// `GET /api/work-items/by-change-requests?ids=`: at most this many at once.
export const BY_CHANGE_REQUESTS_LIMIT = 500;

export const byChangeRequestsQuerySchema = z.object({
  ids: z.preprocess(
    (value) =>
      (Array.isArray(value) ? value : [value])
        .filter((v): v is string => typeof v === 'string')
        .flatMap((v) => v.split(','))
        .map((v) => v.trim())
        .filter((v) => v !== ''),
    z.array(z.uuid()).max(BY_CHANGE_REQUESTS_LIMIT),
  ),
});

// The same, posted: 500 ids do not fit in a request line.
export const byChangeRequestsBodySchema = z.object({
  ids: z.array(z.uuid()).max(BY_CHANGE_REQUESTS_LIMIT),
});

// Keyed by CR id; a CR with no work item is absent.
export const byChangeRequestsResponseSchema = z.object({
  data: z.record(z.string(), linkedWorkItemSchema),
});
export type ByChangeRequestsResponse = z.infer<typeof byChangeRequestsResponseSchema>;

// `GET /api/work-items/by-change-request/:crId`: null when it has none.
export const byChangeRequestResponseSchema = z.object({
  data: linkedWorkItemSchema.nullable(),
});
