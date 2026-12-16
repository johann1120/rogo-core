import { z } from 'zod';
import { isKebabCase } from '../../governance/area-map.js';
import { attachmentIdsSchema } from '../attachments.js';

import { changeRequestSummarySchema } from './change-request-summary.js';

// Work items: the Initiatives, Epics, Requests, Bugs and Tech debt product
// management keeps, one list per customer
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1).
//
// These schemas are the shape of the fields. The rules that span fields — how
// many projects a kind names, the cancel reason, what only an Epic has — are
// `validateWorkItem`'s in `core/work-items/`, driven by its table of
// kinds. The route answers both in one 422, so the form shows every problem at
// once.

// The one place the kinds are written. Adding one adds its value here, its
// input schema below and its row in the api's `kinds.ts`.
export const workItemKindSchema = z.enum(['initiative', 'epic', 'request', 'bug', 'tech_debt']);
export type WorkItemKind = z.infer<typeof workItemKindSchema>;

// Set by hand on the form (decision 4). Canceled closes a work item that will
// not be done, keeps its record, and needs a reason.
export const workItemStatusSchema = z.enum(['todo', 'in_progress', 'done', 'canceled']);
export type WorkItemStatus = z.infer<typeof workItemStatusSchema>;

// Why it ended, kept apart from the status (Jira's resolution, GitHub's
// `state_reason`). Can't reproduce is a Bug's alone.
export const cancelReasonSchema = z.enum(['wont_do', 'duplicate', 'cannot_reproduce']);
export type CancelReason = z.infer<typeof cancelReasonSchema>;

// Critical to Low, in the words Azure DevOps and Mozilla use.
export const severitySchema = z.enum(['critical', 'high', 'medium', 'low']);
export type Severity = z.infer<typeof severitySchema>;

// Empty lets intake decide.
export const requestTypeSchema = z.enum(['feature', 'change', 'chore']);
export type RequestType = z.infer<typeof requestTypeSchema>;

export const techDebtCategorySchema = z.enum([
  'code',
  'design',
  'tests',
  'dependencies',
  'docs',
  'operations',
  'security',
]);
export type TechDebtCategory = z.infer<typeof techDebtCategorySchema>;

// A functional area of a repository's code map, by id (R25): the work item
// stores ids, every screen shows names from the functional area store.
export const workItemFunctionalAreaSchema = z.object({
  repositoryId: z.uuid(),
  functionalAreaId: z
    .string()
    .min(1)
    .max(64)
    .refine(isKebabCase, 'A functional area id is kebab-case.'),
});
export type WorkItemFunctionalArea = z.infer<typeof workItemFunctionalAreaSchema>;

// What a work item's `guidance` is called wherever it is shown — its form, intake's prompt and the
// brief design reads (_plans/plans-in-rogo-work-units.md, 1.3) — and the one line that tells design
// how to use it.
export const GUIDANCE_LABEL = 'Proposed approach — strong default, not binding';
export const GUIDANCE_RULE =
  'Follow it unless the code, the code map or the governing documents say otherwise; record each departure as *Deviation from guidance: what, why*.';

// Text a person must write. Trimmed, so a field of spaces is still empty, and
// the message says what to do whether the field is blank or missing.
function requiredText(message: string): z.ZodString {
  return z.string({ error: message }).trim().min(1, message);
}

// Text a person may leave out; blank is the same as not given.
const optionalText = z
  .string()
  .trim()
  .transform((value) => (value === '' ? null : value))
  .nullish();

// One line, at most 255: a reporter, an environment, where it was found.
const optionalLine = z
  .string()
  .trim()
  .max(255)
  .transform((value) => (value === '' ? null : value))
  .nullish();

// What every kind shares. `description` is labelled per kind, so each kind
// replaces it with its own message. Exported for the store, which tells the
// shared fields from a kind's own by this shape.
export const workItemBaseInputSchema = z.object({
  clientId: z.uuid(),
  customerId: z.uuid(),
  title: requiredText('Give it a title.').max(255),
  description: requiredText('Describe it.'),
  // "Done when": one criterion per line. Never on an Initiative.
  acceptanceCriteria: optionalText,
  // The proposed approach (_plans/plans-in-rogo-work-units.md, 1.1): a plan's phase steps, which
  // design follows unless the code, the code map or the governing documents say otherwise. Only
  // a Request, a Bug or Tech debt takes one (`validateWorkItem`, from the kind's row).
  guidance: optionalText,
  status: workItemStatusSchema.default('todo'),
  cancelReason: cancelReasonSchema.nullish(),
  duplicateOfId: z.uuid().nullish(),
  reporter: optionalLine,
  projectIds: z.array(z.uuid()).default([]),
  // In order; the first is the primary.
  functionalAreas: z.array(workItemFunctionalAreaSchema).default([]),
  // Its attached files (_plans/target-chat-and-attachments.md, 2.4): the save links these and the
  // `attachment:` images its text names, and unlinks the rest. Absent, the files it has stay, and
  // the images its text names are added.
  attachmentIds: attachmentIdsSchema.optional(),
});

export const initiativeInputSchema = workItemBaseInputSchema.extend({
  kind: z.literal('initiative'),
  description: requiredText('Say what is true when it is done.'),
  successMeasure: optionalText,
});

export const epicInputSchema = workItemBaseInputSchema.extend({
  kind: z.literal('epic'),
  description: requiredText('Say what it delivers.'),
  initiativeId: z.uuid().nullish(),
  outOfScope: optionalText,
});

export const requestInputSchema = workItemBaseInputSchema.extend({
  kind: z.literal('request'),
  description: requiredText("Say what's needed."),
  requestType: requestTypeSchema.nullish(),
  why: optionalText,
});

export const bugInputSchema = workItemBaseInputSchema.extend({
  kind: z.literal('bug'),
  description: requiredText('Say what happened.'),
  severity: severitySchema.default('medium'),
  expected: requiredText('Say what should happen.'),
  steps: optionalText,
  environment: optionalLine,
  evidence: optionalText,
  proposedFix: optionalText,
});

export const techDebtInputSchema = workItemBaseInputSchema.extend({
  kind: z.literal('tech_debt'),
  description: requiredText('Say what it is.'),
  cost: requiredText('Say what carrying it costs.'),
  proposedFix: optionalText,
  foundIn: optionalLine,
  category: techDebtCategorySchema.nullish(),
});

// Create and update both send this; the web runs it before it sends.
export const workItemInputSchema = z.discriminatedUnion('kind', [
  initiativeInputSchema,
  epicInputSchema,
  requestInputSchema,
  bugInputSchema,
  techDebtInputSchema,
]);
export type WorkItemInput = z.infer<typeof workItemInputSchema>;
export type WorkItemInputOf<K extends WorkItemKind> = Extract<WorkItemInput, { kind: K }>;

// Every write carries the `updatedAt` it started from; an older one is
// refused with 409 STALE and nothing is overwritten.
const versionSchema = z.object({ updatedAt: z.iso.datetime() });

export const workItemUpdateBodySchema = z.discriminatedUnion('kind', [
  initiativeInputSchema.extend(versionSchema.shape),
  epicInputSchema.extend(versionSchema.shape),
  requestInputSchema.extend(versionSchema.shape),
  bugInputSchema.extend(versionSchema.shape),
  techDebtInputSchema.extend(versionSchema.shape),
]);
export type WorkItemUpdateBody = z.infer<typeof workItemUpdateBodySchema>;

// Status alone, so a row can change it without sending the whole work item.
export const workItemStatusBodySchema = z.object({
  customerId: z.uuid(),
  status: workItemStatusSchema,
  cancelReason: cancelReasonSchema.nullish(),
  duplicateOfId: z.uuid().nullish(),
  updatedAt: z.iso.datetime(),
});
export type WorkItemStatusBody = z.infer<typeof workItemStatusBodySchema>;

export const workItemCustomerQuerySchema = z.object({ customerId: z.uuid() });

// One problem the form shows beside its field. `field` is the input's key
// (`expected`, `projectIds`), or `functionalAreas.1` for an entry.
export const workItemProblemSchema = z.object({
  field: z.string(),
  message: z.string(),
});
export type WorkItemProblem = z.infer<typeof workItemProblemSchema>;

// Who created a work item (_plans/initiatives-and-epics/detailed-design-stage4.md, 11): a
// person, named by the subject they called with, or a system, by its name. Null when the
// request that created it carried no identity.
export const workItemCreatorKindSchema = z.enum(['person', 'system']);
export type WorkItemCreatorKind = z.infer<typeof workItemCreatorKindSchema>;

export const workItemCreatedBySchema = z.object({
  kind: workItemCreatorKindSchema,
  name: z.string(),
});
export type WorkItemCreatedBy = z.infer<typeof workItemCreatedBySchema>;

// Another work item, named: an Initiative's Epics, what a duplicate points at.
export const workItemRefSchema = z.object({
  id: z.uuid(),
  kind: workItemKindSchema,
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  status: workItemStatusSchema,
});
export type WorkItemRef = z.infer<typeof workItemRefSchema>;

// The wire row: the stored work item with its own fields, as one object.
const workItemRowBaseSchema = z.object({
  id: z.uuid(),
  clientId: z.uuid(),
  customerId: z.uuid(),
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  description: z.string(),
  acceptanceCriteria: z.string().nullable(),
  // The proposed approach; null on a kind that takes none.
  guidance: z.string().nullable(),
  status: workItemStatusSchema,
  cancelReason: cancelReasonSchema.nullable(),
  duplicateOfId: z.uuid().nullable(),
  reporter: z.string().nullable(),
  projectIds: z.array(z.uuid()),
  functionalAreas: z.array(workItemFunctionalAreaSchema),
  // Its attached files, on a work item read or saved alone; a list's rows leave it out.
  attachmentIds: z.array(z.uuid()).optional(),
  createdBy: workItemCreatedBySchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const workItemSchema = z.discriminatedUnion('kind', [
  workItemRowBaseSchema.extend({
    kind: z.literal('initiative'),
    successMeasure: z.string().nullable(),
    // Its Epics, in the pane under the text.
    epics: z.array(workItemRefSchema).optional(),
  }),
  workItemRowBaseSchema.extend({
    kind: z.literal('epic'),
    initiativeId: z.uuid().nullable(),
    outOfScope: z.string().nullable(),
  }),
  workItemRowBaseSchema.extend({
    kind: z.literal('request'),
    requestType: requestTypeSchema.nullable(),
    why: z.string().nullable(),
  }),
  workItemRowBaseSchema.extend({
    kind: z.literal('bug'),
    severity: severitySchema,
    expected: z.string(),
    steps: z.string().nullable(),
    environment: z.string().nullable(),
    evidence: z.string().nullable(),
    proposedFix: z.string().nullable(),
  }),
  workItemRowBaseSchema.extend({
    kind: z.literal('tech_debt'),
    cost: z.string(),
    proposedFix: z.string().nullable(),
    foundIn: z.string().nullable(),
    category: techDebtCategorySchema.nullable(),
  }),
]);
export type WorkItem = z.infer<typeof workItemSchema>;

// ── the list: `GET /api/work-items` (chunk 3) ──────────────────────────

// The values of a query parameter given once, repeated or comma-separated.
function valuesOf(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  const given = Array.isArray(value) ? value : [value];
  return given
    .filter((v): v is string => typeof v === 'string')
    .flatMap((v) => v.split(','))
    .map((v) => v.trim())
    .filter((v) => v !== '');
}

// A filter value, repeated (`?kind=bug&kind=epic`) or comma-separated
// (`?kind=bug,epic`).
function repeatable<T extends z.ZodType>(item: T) {
  return z.preprocess(valuesOf, z.array(item).optional());
}

export const workItemListQuerySchema = z.object({
  customerId: z.uuid(),
  kind: repeatable(workItemKindSchema),
  status: repeatable(workItemStatusSchema),
  // `repositoryId:functionalAreaId`; a parent covers its children.
  functionalArea: repeatable(z.string().min(3).max(120)),
  projectId: repeatable(z.uuid()),
  // Who created it (stage 4, 11): `people`, or a system's id.
  createdBy: repeatable(z.union([z.literal('people'), z.uuid()])),
  // A number (`B-17`, `#17`, `17`) or words of a title.
  q: z.string().max(200).optional(),
});
export type WorkItemListQuery = z.infer<typeof workItemListQuerySchema>;

const statusCountsSchema = z.object({
  todo: z.number().int(),
  in_progress: z.number().int(),
  done: z.number().int(),
  canceled: z.number().int(),
});

// An Initiative's Epics, summed: its strip, "n of m done", and the areas and
// projects it is matched and shown by.
export const initiativeRollupSchema = z.object({
  epicCount: z.number().int().nonnegative(),
  statusCounts: statusCountsSchema,
  functionalAreas: z.array(workItemFunctionalAreaSchema),
  projectIds: z.array(z.uuid()),
  changeRequestCount: z.number().int().nonnegative(),
});
export type InitiativeRollup = z.infer<typeof initiativeRollupSchema>;

// A row of the list: ids only; `names` in the response names them.
export const workItemListRowSchema = z.object({
  id: z.uuid(),
  kind: workItemKindSchema,
  number: z.number().int().positive(),
  displayNumber: z.string(),
  title: z.string(),
  status: workItemStatusSchema,
  cancelReason: cancelReasonSchema.nullable(),
  // The work item a duplicate points at; null unless canceled as a duplicate.
  duplicateOfId: z.uuid().nullable(),
  // An Epic's Initiative; null for every other kind.
  initiativeId: z.uuid().nullable(),
  projectIds: z.array(z.uuid()),
  functionalAreas: z.array(workItemFunctionalAreaSchema),
  // A Bug's; null for every other kind.
  severity: severitySchema.nullable(),
  // Its change requests, in its order (stage 2, chunk 4d); `changeRequests`
  // in the response has their summaries.
  changeRequestIds: z.array(z.string()),
  // The work items it comes after (stage 4, 7a): the list nests them under it, and the pane
  // holds its Start intake until each is intaken — it has a change request that is not
  // cancelled, or it is Done or Canceled. The screen's rule only: the api takes an intake in any
  // order.
  comesAfter: z
    .array(z.object({ id: z.uuid(), displayNumber: z.string(), intaken: z.boolean() }))
    .default([]),
  // Open, every change request closed and at least one completed (`isReadyToClose`, the rule
  // Delivery's and Work's counts use): the list marks it, waiting for you to mark it Done.
  readyToClose: z.boolean().optional(),
  // An Initiative shown only for its matching Epics.
  context: z.boolean(),
  rollup: initiativeRollupSchema.nullable(),
  // A person or a system, named (stage 4, 11).
  createdBy: workItemCreatedBySchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkItemListRow = z.infer<typeof workItemListRowSchema>;

export const workItemListNamesSchema = z.object({
  // Every project of the customer, with its product. A row naming a project
  // not here names one removed on the org side.
  projects: z.record(
    z.string(),
    z.object({ name: z.string(), productId: z.string(), productName: z.string() }),
  ),
  // Keyed `repositoryId:functionalAreaId`, for every area the rows name that
  // is in its code map: its name, and the names of the areas above it. One
  // the rows name that is not here has left its code map.
  functionalAreas: z.record(
    z.string(),
    z.object({ name: z.string(), path: z.array(z.string()), repositoryName: z.string() }),
  ),
  // Every system the Created by counts name, by id (stage 4, 11).
  systems: z.record(z.string(), z.object({ name: z.string() })),
});
export type WorkItemListNames = z.infer<typeof workItemListNamesSchema>;

export const workItemListResponseSchema = z.object({
  data: z.array(workItemListRowSchema),
  // The work items the filters match, before the cap of 500.
  total: z.number().int().nonnegative(),
  // Every work item of the customer.
  customerTotal: z.number().int().nonnegative(),
  // Per filter value, over every work item of the customer.
  counts: z.object({
    kind: z.record(z.string(), z.number().int()),
    status: z.record(z.string(), z.number().int()),
    functionalArea: z.record(z.string(), z.number().int()),
    project: z.record(z.string(), z.number().int()),
    // `people`, or a system's id (stage 4, 11).
    createdBy: z.record(z.string(), z.number().int()),
  }),
  names: workItemListNamesSchema,
  // The summary of every change request the rows name, keyed by id, from one
  // read (chunk 4d). A CR that no longer exists is absent; so is the map when
  // no row names a change request.
  changeRequests: z.record(z.string(), changeRequestSummarySchema).optional(),
});
export type WorkItemListResponse = z.infer<typeof workItemListResponseSchema>;
