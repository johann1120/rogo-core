// The work tracking agent interface's act tools (_plans/work-tracking-agent-interface.md, 3.3 and
// 3.4): the tools of `rogo-work` that change a work item or its chain. Each one either acts at
// once — only `mark_done`, and only when the policy (`features/agent-interface/policy.ts`) lets
// the operations System act alone — or stores the call as an approval request about the work item
// and answers `needs_approval` with the link a person opens. Every act tool names the customer
// and takes the agent's `reason`, which rides on the audit line of whatever it does.
//
// The names are the work tracking interface's own: none is a name of the change request
// interface's tools, so the approvals keep one executor per tool name.

import { z } from 'zod';

import {
  approvalSubjectSchema,
  needsApprovalResultSchema,
} from '../../platform/agent-approvals/approvals.js';
import { attachmentIdsSchema } from '../attachments.js';
import {
  cancelReasonSchema,
  requestTypeSchema,
  severitySchema,
  techDebtCategorySchema,
  workItemFunctionalAreaSchema,
  workItemStatusSchema,
} from '../work-items/work-item.js';

const customerId = z.uuid();
const workItemId = z.uuid();
const changeRequestId = z.uuid();
// Why the agent acts: on the audit line, and on the approval page when a person decides.
const reason = z.string().trim().min(1).max(2000);
// Text an edit writes; blank clears a field that may be empty (`workItemInputSchema` decides).
const text = z.string().max(20_000);

// ── Inputs ──────────────────────────────────────────────────────────────────

// Mark it Done. Alone when it is ready to close, every change request of it completed and every
// "Done when" line covered; otherwise a person approves.
export const markDoneInputSchema = z.object({ customerId, workItemId, reason });

// Its status: To Do, In Progress, Done, or Canceled with a reason of its kind (`duplicate` names
// the work item it duplicates). Always a person's approval.
export const setStatusInputSchema = z.object({
  customerId,
  workItemId,
  status: workItemStatusSchema,
  cancelReason: cancelReasonSchema.nullish(),
  duplicateOfId: z.uuid().nullish(),
  reason,
});

// The fields `edit_work_item` may change, in the order a form shows them.
export const EDITABLE_FIELDS = [
  'title',
  'description',
  'acceptanceCriteria',
  'guidance',
  'successMeasure',
  'outOfScope',
  'why',
  'expected',
  'steps',
  'environment',
  'evidence',
  'cost',
  'proposedFix',
  'foundIn',
  'severity',
  'requestType',
  'category',
  'reporter',
  'initiativeId',
  'functionalAreas',
  'projectIds',
  'attachmentIds',
] as const;
export type EditableField = (typeof EDITABLE_FIELDS)[number];

const editableWords = {
  title: z.string().max(255).optional(),
  description: text.optional(),
  acceptanceCriteria: text.nullable().optional(),
  guidance: text.nullable().optional(),
  successMeasure: text.nullable().optional(),
  outOfScope: text.nullable().optional(),
  why: text.nullable().optional(),
  expected: text.optional(),
  steps: text.nullable().optional(),
  environment: z.string().max(255).nullable().optional(),
  evidence: text.nullable().optional(),
  cost: text.optional(),
  proposedFix: text.nullable().optional(),
  foundIn: z.string().max(255).nullable().optional(),
  severity: severitySchema.optional(),
  requestType: requestTypeSchema.nullable().optional(),
  category: techDebtCategorySchema.nullable().optional(),
  reporter: z.string().max(255).nullable().optional(),
  initiativeId: z.uuid().nullable().optional(),
  functionalAreas: z.array(workItemFunctionalAreaSchema).max(50).optional(),
};

// Its words: the title, the description, "Done when" (one line each), the proposed approach
// (`guidance`: a Request's, a Bug's or Tech debt's) and the kind's own text
// (an Initiative's success measure; an Epic's out of scope; a Request's why; a Bug's what should
// happen, steps, environment and evidence; Tech debt's cost, proposed fix and where it was
// found), and its projects (`projectIds`, the full list). Only the fields named change; at least
// one is named. Always a person's approval.
export const editWorkItemInputSchema = z
  .object({
    customerId,
    workItemId,
    ...editableWords,
    projectIds: z.array(z.uuid()).min(1).max(50).optional(),
    attachmentIds: attachmentIdsSchema
      .optional()
      .describe('Its files, the full list: one left out is taken off. attachment_add adds one.'),
    reason,
  })
  // eslint-disable-next-line security/detect-object-injection -- `field` is one of EDITABLE_FIELDS
  .refine((input) => EDITABLE_FIELDS.some((field) => input[field] !== undefined), {
    message: 'Name at least one field to change.',
    path: ['title'],
  });

// Start a linked draft whose predecessor ended (failed or cancelled), as the pane's Start anyway:
// past the ended predecessor, and past an overlap warning. Always a person's approval.
export const startAnywayInputSchema = z.object({ customerId, changeRequestId, reason });

// A comes-after edge: a change request after a change request (the later one a draft with a work
// item), or a work item after a work item.
export const orderEdgeInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('change_request'), changeRequestId, afterId: changeRequestId }),
  z.object({
    kind: z.literal('work_item'),
    workItemId,
    afterWorkItemId: workItemId,
  }),
]);
export type OrderEdgeInput = z.infer<typeof orderEdgeInputSchema>;

// Put the edge, with a note to the later one. Always a person's approval.
export const orderAfterInputSchema = z.object({
  customerId,
  edge: orderEdgeInputSchema,
  note: z.string().trim().max(2000).nullish(),
  reason,
});

// Remove the edge. Always a person's approval.
export const removeOrderInputSchema = z.object({ customerId, edge: orderEdgeInputSchema, reason });

// Link a change request by hand, naming the "Done when" lines it delivers (`DW1`…) and, on an
// Epic, what it comes after (left out: the default, as the pane's). Always a person's approval.
export const linkChangeRequestInputSchema = z.object({
  customerId,
  workItemId,
  changeRequestId,
  covers: z.array(z.string().trim().min(1).max(20)).max(50).default([]),
  after: z.array(changeRequestId).max(50).optional(),
  reason,
});

// Unlink a change request linked by hand. Always a person's approval.
export const unlinkChangeRequestInputSchema = z.object({
  customerId,
  workItemId,
  changeRequestId,
  reason,
});

// Make a Request, a Bug or Tech debt an Epic, adding projects of the customer. Always a person's
// approval.
export const convertToEpicInputSchema = z.object({
  customerId,
  workItemId,
  addProjectIds: z.array(z.uuid()).max(20).default([]),
  reason,
});

// Delete a work item, as the page's "Delete…" (`DELETE /work-items/:id`): refused while it has a
// live change request (cancel it instead). Always a person's approval.
export const workItemDeleteInputSchema = z.object({ customerId, workItemId, reason });

// A new work item from an existing one (_plans/intake-reruns-and-ask-about-intake.md, 5.3): its
// kind, text, "Done when" lines, projects, functional areas and attached files, To Do, with the
// fields `edits` names changed — "re-create it" in one act. Always a person's approval.
export const workItemDuplicateInputSchema = z.object({
  customerId,
  workItemId,
  edits: z.object(editableWords).optional(),
  reason,
});

// Every act tool, by name: what the route serves, and what its spec lists.
export const WORK_ACT_TOOL_INPUTS = {
  mark_done: markDoneInputSchema,
  set_status: setStatusInputSchema,
  edit_work_item: editWorkItemInputSchema,
  start_anyway: startAnywayInputSchema,
  order_after: orderAfterInputSchema,
  remove_order: removeOrderInputSchema,
  link_change_request: linkChangeRequestInputSchema,
  unlink_change_request: unlinkChangeRequestInputSchema,
  convert_to_epic: convertToEpicInputSchema,
  work_item_delete: workItemDeleteInputSchema,
  work_item_duplicate: workItemDuplicateInputSchema,
} as const;

export type WorkActToolInputName = keyof typeof WORK_ACT_TOOL_INPUTS;
export type WorkActToolInput<T extends WorkActToolInputName> = z.infer<
  (typeof WORK_ACT_TOOL_INPUTS)[T]
>;

// ── Results ─────────────────────────────────────────────────────────────────

// What an act tool did when the policy let it act alone (only `mark_done`).
// - `done`: it took effect now;
// - `reused`: this execution had already taken effect, nothing was done again;
// - `refused`: the service, checking again in its own transaction, said no; nothing was done
//   (`output` says why — for `mark_done`, what moved since the facts were read);
// - `failed`: the service tried and it did not take effect.
export const workActedResultSchema = z.object({
  status: z.enum(['done', 'reused', 'refused', 'failed']),
  decision: z.literal('alone'),
  // Why the policy let it act alone.
  policy: z.string(),
  says: z.string(),
  // What it acted on: the work item.
  subject: approvalSubjectSchema,
  // The execution it ran under, on its audit line.
  executionId: z.string(),
  // The service's own answer.
  output: z.unknown(),
});
export type WorkActedResult = z.infer<typeof workActedResultSchema>;

// Every act tool answers one of the two: it acted, or it needs a person's approval (with why the
// policy did not let it act alone, beside the request's own fields).
export const workActToolResultSchema = z.union([
  workActedResultSchema,
  needsApprovalResultSchema.extend({ policy: z.string() }),
]);
export type WorkActToolResult = z.infer<typeof workActToolResultSchema>;

export const WORK_ACT_TOOL_RESULTS = {
  mark_done: workActToolResultSchema,
  set_status: workActToolResultSchema,
  edit_work_item: workActToolResultSchema,
  start_anyway: workActToolResultSchema,
  order_after: workActToolResultSchema,
  remove_order: workActToolResultSchema,
  link_change_request: workActToolResultSchema,
  unlink_change_request: workActToolResultSchema,
  convert_to_epic: workActToolResultSchema,
  work_item_delete: workActToolResultSchema,
  work_item_duplicate: workActToolResultSchema,
} as const;
