import { z } from 'zod';

import { crStatusSchema } from '../../change-requests/change-request.js';

import { changeRequestSummarySchema } from './change-request-summary.js';
import { workItemRefSchema, workItemStatusSchema } from './work-item.js';

// Chains (_plans/initiatives-and-epics/detailed-design-stage4.md, 7a): a change request after any
// other change request of the customer, in any work item and repository, and a work item after
// another, each with a note to the later one. Work items keeps the order; readiness reads it.

// What a draft waits on, or was ended by: a change request it comes after, or a work item its
// work item comes after that has no change request (that is not cancelled) yet.
export const predecessorRefSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('change_request'),
    id: z.uuid(),
    displayNumber: z.string(),
    status: crStatusSchema,
  }),
  z.object({
    kind: z.literal('work_item'),
    id: z.uuid(),
    displayNumber: z.string(),
    status: workItemStatusSchema,
  }),
]);
export type PredecessorRef = z.infer<typeof predecessorRefSchema>;

// One that ended: a change request that failed or was cancelled, or a work item with no change
// request that was canceled. `endedAt`: its last change, which is the end unless something
// touched it after.
export const endedPredecessorSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('change_request'),
    id: z.uuid(),
    displayNumber: z.string(),
    status: z.enum(['failed', 'cancelled']),
    endedAt: z.string(),
  }),
  z.object({
    kind: z.literal('work_item'),
    id: z.uuid(),
    displayNumber: z.string(),
    status: z.literal('canceled'),
    endedAt: z.string(),
  }),
]);
export type EndedPredecessor = z.infer<typeof endedPredecessorSchema>;

// Whether a CR's turn has come, from what it comes after
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b; stage 4, 7a: the chain, across
// work items). Decided on the api from their status, never their in-flight state; it matters
// for a draft.
export const changeRequestReadinessSchema = z.discriminatedUnion('kind', [
  // Everything it comes after completed (merged or with its PR open). `since`:
  // the newest of those completions; when it was linked if it comes after nothing.
  z.object({ kind: z.literal('ready'), since: z.string() }),
  // These it comes after are still open.
  z.object({ kind: z.literal('waits'), on: z.array(predecessorRefSchema).min(1) }),
  // These it comes after failed or were cancelled: the person decides.
  z.object({ kind: z.literal('ended'), by: z.array(endedPredecessorSchema).min(1) }),
]);
export type ChangeRequestReadiness = z.infer<typeof changeRequestReadinessSchema>;

// Who wrote an order row: an intake's or a rework's plan, or a person.
export const orderSourceSchema = z.enum(['plan', 'manual']);
export type OrderSource = z.infer<typeof orderSourceSchema>;

export const ORDER_NOTE_MAX = 2000;

// ── `GET /api/work-items/:id/order?customerId=` ────────────────────────────

// One "comes after" between change requests, seen from one of them: the other one, its work
// item, and the note to the later one.
export const changeRequestOrderEntrySchema = z.object({
  changeRequest: changeRequestSummarySchema,
  // The other one's work item; null when it has none.
  workItem: workItemRefSchema.nullable(),
  note: z.string().nullable(),
  source: orderSourceSchema,
  createdBy: z.string().nullable(),
  updatedAt: z.string(),
});
export type ChangeRequestOrderEntry = z.infer<typeof changeRequestOrderEntrySchema>;

export const workItemOrderEntrySchema = z.object({
  workItem: workItemRefSchema,
  note: z.string().nullable(),
  createdBy: z.string().nullable(),
  updatedAt: z.string(),
});
export type WorkItemOrderEntry = z.infer<typeof workItemOrderEntrySchema>;

export const workItemOrderViewSchema = z.object({
  // Each of the work item's change requests, in its order: what it comes after and what comes
  // after it, in and outside the work item.
  changeRequests: z.array(
    z.object({
      changeRequestId: z.uuid(),
      comesAfter: z.array(changeRequestOrderEntrySchema),
      comesBefore: z.array(changeRequestOrderEntrySchema),
      readiness: changeRequestReadinessSchema,
    }),
  ),
  // What the work item comes after, and what comes after it.
  comesAfter: z.array(workItemOrderEntrySchema),
  comesBefore: z.array(workItemOrderEntrySchema),
});
export type WorkItemOrderView = z.infer<typeof workItemOrderViewSchema>;

export const orderQuerySchema = z.object({ customerId: z.uuid() });

// `PUT /api/work-items/change-requests/:crId/after/:afterId` and
// `PUT /api/work-items/:id/after/:afterWorkItemId`: add, or edit the note.
export const putOrderBodySchema = z.object({
  customerId: z.uuid(),
  note: z.string().trim().max(ORDER_NOTE_MAX).nullable().default(null),
});
export type PutOrderBody = z.infer<typeof putOrderBodySchema>;

export const changeRequestOrderParamsSchema = z.object({ crId: z.uuid(), afterId: z.uuid() });
export const workItemOrderParamsSchema = z.object({ id: z.uuid(), afterWorkItemId: z.uuid() });

// `POST /api/work-items/change-requests/:crId/start?customerId=&anyway=`: a draft whose turn has
// come, or, with `anyway`, one whose predecessor ended or one the start admission warns overlaps
// started work (`OVERLAP_WARNING`). In the query, so the Dashboard's action href carries all of it
// and the web posts it as it is.
export const startLinkedQuerySchema = z.object({
  customerId: z.uuid(),
  anyway: z.stringbool().default(false),
});
export type StartLinkedQuery = z.infer<typeof startLinkedQuerySchema>;
export const startLinkedParamsSchema = z.object({ crId: z.uuid() });
