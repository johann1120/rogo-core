// The work tracking agent interface's read tools (_plans/work-tracking-agent-interface.md, 2.1 and
// 2.4): Rogo's MCP server `rogo-work` for the operator's bot at
// `/api/work-items/agent-interface/mcp`, which only the operations System calls. Nothing here
// changes state. Every tool takes the customer whose work items it reads. Every result is written
// for a model: a `says` sentence plus ids and display numbers, and every work item in it names its
// next action — a tool here, a tool of the change request interface (`rogo-cr`), or nothing, it is
// moving. Readiness is the api's, decided once (`rule.readiness-decided-once`); these shapes only
// carry it.
//
// The names are the work tracking interface's own: none is a name of the change request
// interface's tools (`../../change-requests/agent-interface/`), so one bot can hold both servers.

import { z } from 'zod';

import { crStatusSchema } from '../../change-requests/change-request.js';
import { inFlightStateSchema } from '../../dispatch/in-flight/state.js';
import { attachmentStoredContentTypeSchema } from '../attachments.js';
import { similarWorkSuggestionSchema } from '../work-items/aids.js';
import { doneWhenLineSchema } from '../work-items/change-requests.js';
import { changeRequestReadinessSchema, endedPredecessorSchema } from '../work-items/order.js';
import { workItemProposalSchema } from '../work-items/proposals.js';
import {
  workItemFunctionalAreaSchema,
  workItemKindSchema,
  workItemRefSchema,
  workItemStatusSchema,
} from '../work-items/work-item.js';

const customerId = z.uuid();
const workItemId = z.uuid();
// A work item's number as a person writes it: `E-3`, `#3` or `3`. Numbers are per customer, one
// sequence for every kind, so the prefix is not needed to find it.
function isWorkItemNumber(value: string): boolean {
  if (value.startsWith('#')) return /^[1-9]\d{0,8}$/.test(value.slice(1));
  const dash = value.indexOf('-');
  const prefix = dash === -1 ? null : value.slice(0, dash);
  const digits = dash === -1 ? value : value.slice(dash + 1);
  return (prefix === null || /^[A-Za-z]{1,3}$/.test(prefix)) && /^[1-9]\d{0,8}$/.test(digits);
}
const workItemNumber = z.union([
  z.number().int().positive(),
  z.string().trim().refine(isWorkItemNumber, 'A number is E-3, #3 or 3'),
]);

// One work item, by its id or its number: exactly one of the two.
const oneWorkItemShape = {
  customerId,
  id: workItemId.optional(),
  number: workItemNumber.optional(),
};
function exactlyOneOfIdOrNumber(input: { id?: string | undefined; number?: unknown }): boolean {
  return (input.id === undefined) !== (input.number === undefined);
}
const oneOfIdOrNumber = {
  message: 'Name the work item by `id` or by `number`, not both.',
  path: ['id'],
};

// ── Inputs ──────────────────────────────────────────────────────────────────

// One customer's work items, filtered. Every filter is optional; together they narrow.
export const listWorkItemsInputSchema = z.object({
  customerId,
  kind: z.array(workItemKindSchema).min(1).max(5).optional(),
  status: z.array(workItemStatusSchema).min(1).max(4).optional(),
  // A number (`B-17`, `#17`, `17`) or words of a title, as the Work items page's search.
  text: z.string().trim().min(1).max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

// One work item put together: its change requests in wave order with their readiness, the
// "Done when" lines nothing covers, whether it is ready to close, whether its plan moved a started
// change request, and the proposal it was filed from.
export const explainWorkItemInputSchema = z
  .object(oneWorkItemShape)
  .refine(exactlyOneOfIdOrNumber, oneOfIdOrNumber);

// Its place in the chain: the work items it comes after and that come after it, and its change
// requests in order with their readiness.
export const workChainInputSchema = z
  .object(oneWorkItemShape)
  .refine(exactlyOneOfIdOrNumber, oneOfIdOrNumber);

// The customer's drafts that cannot start on their own: those whose predecessor ended (a person's
// Start anyway or Cancel), and those that wait on a work item with no change request linked.
export const whatsBlockedInputSchema = z.object({ customerId });

// The customer's open work items whose change requests are all closed, at least one completed.
export const readyToCloseInputSchema = z.object({ customerId });

// In Progress work items none of whose change requests moved in `days`, and In Progress ones with
// no change request.
export const staleWorkInputSchema = z.object({
  customerId,
  days: z.number().int().min(1).max(365).default(7),
});

// Work items like this one, from the work item form's model aid ("Already in the list?"). Every
// call is a model call; the tool's description says so. The client is the customer's.
export const similarWorkInputSchema = z
  .object({
    customerId,
    id: workItemId.optional().describe('A work item already in the list.'),
    kind: workItemKindSchema.optional().describe('A draft not filed yet: its kind, and its text.'),
    title: z.string().max(255).optional(),
    description: z.string().max(20_000).optional(),
    projectIds: z.array(z.uuid()).max(50).optional(),
    functionalAreas: z.array(workItemFunctionalAreaSchema).max(50).optional(),
  })
  .refine(({ id, kind }) => id !== undefined || kind !== undefined, {
    message: 'Name a work item by `id`, or a draft by its `kind` and text.',
    path: ['id'],
  });

// Every read tool, by name: what the route serves, and what its spec lists.
export const WORK_READ_TOOL_INPUTS = {
  list_work_items: listWorkItemsInputSchema,
  explain_work_item: explainWorkItemInputSchema,
  work_chain: workChainInputSchema,
  whats_blocked: whatsBlockedInputSchema,
  ready_to_close: readyToCloseInputSchema,
  stale_work: staleWorkInputSchema,
  similar_work: similarWorkInputSchema,
} as const;

export type WorkReadToolName = keyof typeof WORK_READ_TOOL_INPUTS;
export type WorkReadToolInput<T extends WorkReadToolName> = z.infer<
  (typeof WORK_READ_TOOL_INPUTS)[T]
>;

// ── Results ─────────────────────────────────────────────────────────────────

// `says`: what the result means, in a sentence or two, for the model to pass on.
const says = z.string();

// What an agent would do next about a work item or one of its change requests. `tool` is the tool
// to call and `server` the interface it is on: `rogo-work` (this one) or `rogo-cr` (the change
// request interface, for a change request's run). Both null: nothing to call — it is moving, or
// it is closed. `changeRequestId` names the change request a `rogo-cr` tool is called for; `also`
// the other tools that fit; `link` a page a person opens; `says` the sentence a model passes on.
export const workNextActionSchema = z.object({
  tool: z.string().nullable(),
  server: z.enum(['rogo-work', 'rogo-cr']).nullable(),
  changeRequestId: z.uuid().nullable(),
  also: z.array(z.string()),
  link: z.string().nullable(),
  says: z.string(),
});
export type WorkNextAction = z.infer<typeof workNextActionSchema>;

// A work item's change requests, counted by status: how many there are, and how many of each.
export const workItemCrCountsSchema = z.object({
  total: z.number().int().nonnegative(),
  byStatus: z.partialRecord(crStatusSchema, z.number().int().positive()),
});
export type WorkItemCrCounts = z.infer<typeof workItemCrCountsSchema>;

// A change request another one comes after, named.
export const workChangeRequestRefSchema = z.object({
  id: z.uuid(),
  displayNumber: z.string(),
  status: crStatusSchema,
  // Its work item; null when it has none.
  workItem: workItemRefSchema.nullable(),
});
export type WorkChangeRequestRef = z.infer<typeof workChangeRequestRefSchema>;

// An ended predecessor, explained: a change request that failed or was cancelled, with its title
// and its work item, or a work item with no change request that was canceled.
export const endedPredecessorExplainedSchema = z.object({
  predecessor: endedPredecessorSchema,
  title: z.string(),
  // The change request's work item; for a work item, the work item itself. Null when a change
  // request has none.
  workItem: workItemRefSchema.nullable(),
  says,
});
export type EndedPredecessorExplained = z.infer<typeof endedPredecessorExplainedSchema>;

// One of a work item's change requests, in its order.
export const workItemCrEntrySchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  status: crStatusSchema,
  // Where it is, from the CR workflow's one derivation; null once it failed or was cancelled.
  state: inFlightStateSchema.nullable(),
  // Its place in the work item: the link's position, and on an Epic the plan's wave it runs in
  // (1 is the first); null when it is not in a wave.
  position: z.number().int().positive(),
  wave: z.number().int().positive().nullable(),
  // The "Done when" lines it delivers.
  covers: z.array(doneWhenLineSchema),
  // The change requests it comes after, in any work item.
  after: z.array(workChangeRequestRefSchema),
  readiness: changeRequestReadinessSchema,
  // When its readiness is `ended`: each ended predecessor, explained. Empty otherwise.
  endedBy: z.array(endedPredecessorExplainedSchema),
  // Each newer version of its Epic's plan that changes it, with what changes for it. Only for a
  // started change request: empty for a draft, which a plan rework restates in place.
  planMoved: z.array(z.object({ version: z.number().int().positive(), what: z.string() })),
  prUrl: z.string().nullable(),
  updatedAt: z.string(),
  says,
  nextAction: workNextActionSchema,
});
export type WorkItemCrEntry = z.infer<typeof workItemCrEntrySchema>;

// The proposal a work item was filed from: who proposed it and why, and who decided.
export const workItemOriginSchema = workItemProposalSchema.pick({
  id: true,
  key: true,
  kind: true,
  status: true,
  rationale: true,
  proposer: true,
  proposedBy: true,
  changeRequestId: true,
  changeRequestRef: true,
  decidedBy: true,
  decidedAt: true,
  link: true,
  createdAt: true,
});
export type WorkItemOrigin = z.infer<typeof workItemOriginSchema>;

// A draft as the blocked list names it.
export const blockedDraftSchema = z.object({
  id: z.uuid(),
  displayNumber: z.string(),
  title: z.string(),
  repositoryId: z.uuid(),
  repositoryName: z.string(),
  // Its work item; null when it has none.
  workItem: workItemRefSchema.nullable(),
});
export type BlockedDraft = z.infer<typeof blockedDraftSchema>;

export const listWorkItemsResultSchema = z.object({
  says,
  customerId,
  workItems: z.array(
    workItemRefSchema.extend({
      changeRequests: workItemCrCountsSchema,
      says,
      nextAction: workNextActionSchema,
    }),
  ),
  // How many matched before `limit`.
  total: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ListWorkItemsResult = z.infer<typeof listWorkItemsResultSchema>;

export const attachedFileSchema = z.object({
  id: z.uuid(),
  filename: z.string(),
  contentType: attachmentStoredContentTypeSchema,
  bytes: z.number().int(),
});
export type AttachedFile = z.infer<typeof attachedFileSchema>;

export const explainWorkItemResultSchema = z.object({
  says,
  customerId,
  workItem: workItemRefSchema,
  // An Epic's Initiative; null for every other kind, or an Epic under none.
  initiative: workItemRefSchema.nullable(),
  sections: z.array(z.object({ label: z.string(), text: z.string() })),
  settled: z.array(z.object({ name: z.string(), value: z.string() })),
  guidance: z.string().nullable(),
  files: z.array(attachedFileSchema),
  // Its change requests in wave order (an Epic's plan), then the link's order.
  changeRequests: z.array(workItemCrEntrySchema),
  // Every "Done when" line, numbered, and the ones no change request covers. `uncovered` is empty
  // until it has a change request.
  doneWhen: z.array(doneWhenLineSchema),
  uncovered: z.array(doneWhenLineSchema),
  // Every change request is closed, at least one completed, and the work item is still open.
  readyToClose: z.boolean(),
  // A newer version of its Epic's plan changes a change request that already started.
  planMovedStarted: z.boolean(),
  // The proposal it was filed from; null when a person filed it.
  proposal: workItemOriginSchema.nullable(),
  nextAction: workNextActionSchema,
});
export type ExplainWorkItemResult = z.infer<typeof explainWorkItemResultSchema>;

// One "comes after" between work items, seen from one of them: the other one, the note to the
// later one, and its change requests counted.
export const workChainLinkSchema = z.object({
  workItem: workItemRefSchema,
  note: z.string().nullable(),
  changeRequests: workItemCrCountsSchema,
  says,
});
export type WorkChainLink = z.infer<typeof workChainLinkSchema>;

export const workChainResultSchema = z.object({
  says,
  customerId,
  workItem: workItemRefSchema,
  // What it comes after, and what comes after it.
  comesAfter: z.array(workChainLinkSchema),
  comesBefore: z.array(workChainLinkSchema),
  // Its change requests in order, each with what it comes after, its readiness and the plan moves
  // of a started one.
  changeRequests: z.array(workItemCrEntrySchema),
  planMovedStarted: z.boolean(),
  nextAction: workNextActionSchema,
});
export type WorkChainResult = z.infer<typeof workChainResultSchema>;

export const whatsBlockedResultSchema = z.object({
  says,
  customerId,
  // Drafts whose readiness is `ended`: a person starts it anyway or cancels it.
  ended: z.array(
    z.object({
      changeRequest: blockedDraftSchema,
      endedBy: z.array(endedPredecessorExplainedSchema).min(1),
      says,
      nextAction: workNextActionSchema,
    }),
  ),
  // Drafts that wait on a work item with nothing linked: nothing will start them until a change
  // request is linked to that work item, or the order is removed.
  waitsOnEmptyWorkItem: z.array(
    z.object({
      changeRequest: blockedDraftSchema,
      waitsOn: z.array(workItemRefSchema).min(1),
      says,
      nextAction: workNextActionSchema,
    }),
  ),
});
export type WhatsBlockedResult = z.infer<typeof whatsBlockedResultSchema>;

export const readyToCloseResultSchema = z.object({
  says,
  customerId,
  workItems: z.array(
    workItemRefSchema.extend({
      changeRequests: workItemCrCountsSchema,
      // The "Done when" lines no change request covers: a work item with any is closed by a
      // person, not on the facts alone.
      uncovered: z.array(doneWhenLineSchema),
      says,
      nextAction: workNextActionSchema,
    }),
  ),
});
export type ReadyToCloseResult = z.infer<typeof readyToCloseResultSchema>;

export const staleWorkResultSchema = z.object({
  says,
  customerId,
  days: z.number().int().positive(),
  // In Progress, and none of its change requests moved in `days`.
  stale: z.array(
    workItemRefSchema.extend({
      changeRequests: workItemCrCountsSchema,
      // The newest change of any of its change requests (ISO), and which one it was.
      lastMovedAt: z.string(),
      lastMoved: z.object({ id: z.uuid(), displayNumber: z.string() }),
      says,
      nextAction: workNextActionSchema,
    }),
  ),
  // In Progress with no change request linked.
  noChangeRequests: z.array(
    workItemRefSchema.extend({
      // Its last change (ISO).
      updatedAt: z.string(),
      says,
      nextAction: workNextActionSchema,
    }),
  ),
});
export type StaleWorkResult = z.infer<typeof staleWorkResultSchema>;

export const similarWorkResultSchema = z.object({
  says,
  customerId,
  workItem: workItemRefSchema.nullable(),
  // Each work item the model found alike, with its reason. A suggestion, never a decision.
  suggestions: z.array(similarWorkSuggestionSchema.extend({ nextAction: workNextActionSchema })),
});
export type SimilarWorkResult = z.infer<typeof similarWorkResultSchema>;

// Every read tool's result, by name.
export const WORK_READ_TOOL_RESULTS = {
  list_work_items: listWorkItemsResultSchema,
  explain_work_item: explainWorkItemResultSchema,
  work_chain: workChainResultSchema,
  whats_blocked: whatsBlockedResultSchema,
  ready_to_close: readyToCloseResultSchema,
  stale_work: staleWorkResultSchema,
  similar_work: similarWorkResultSchema,
} as const satisfies Record<WorkReadToolName, z.ZodType>;

export type WorkReadToolResult<T extends WorkReadToolName> = z.infer<
  (typeof WORK_READ_TOOL_RESULTS)[T]
>;
