// Proposed work items (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.1–1.5): a work item a
// System or person asks a person to file. A caller proposes with `work_item_propose` and reads
// its own with `work_item_proposals`; a person accepts, declines, reconsiders or files it on the
// Work items page (`/api/work-item-proposals`). Nothing is filed until a person accepts; Rogo then
// files the draft as that person, with the proposer as reporter.

import { z } from 'zod';
import { proposalProposerSchema } from '../../shared/proposal-proposer.js';
import { attachmentIdsSchema } from '../attachments.js';
import { requestTypeSchema, severitySchema, techDebtCategorySchema } from './work-item.js';

// The proposed work item's kinds: a Request, a Bug or Tech debt (`work-item-creator.ts`).
export const workItemProposalKindSchema = z.enum(['request', 'bug', 'tech_debt']);
export type WorkItemProposalKind = z.infer<typeof workItemProposalKindSchema>;

export const workItemProposalStatusSchema = z.enum(['pending', 'accepted', 'declined']);
export type WorkItemProposalStatus = z.infer<typeof workItemProposalStatusSchema>;

// The work item as the bot drafts it: its text and its kind's fields. No customer, client or
// project — the customer is the System's, the project comes from the change request or from the
// person who accepts it.
export const workItemProposalDraftShape = {
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1).max(20_000),
  acceptanceCriteria: z.string().trim().max(20_000).optional(),
  // Tech debt.
  cost: z.string().trim().max(4000).optional(),
  proposedFix: z.string().trim().max(20_000).optional(),
  foundIn: z.string().trim().max(255).optional(),
  category: techDebtCategorySchema.optional(),
  // A Bug.
  expected: z.string().trim().max(20_000).optional(),
  severity: severitySchema.optional(),
  steps: z.string().trim().max(20_000).optional(),
  environment: z.string().trim().max(255).optional(),
  evidence: z.string().trim().max(20_000).optional(),
  // A Request.
  requestType: requestTypeSchema.optional(),
  why: z.string().trim().max(20_000).optional(),
  attachmentIds: attachmentIdsSchema
    .optional()
    .describe('Files already uploaded with file_upload to attach to it.'),
};

export const workItemProposalDraftSchema = z.object(workItemProposalDraftShape);
export type WorkItemProposalDraft = z.infer<typeof workItemProposalDraftSchema>;

// The built-in System review follow-ups are proposed as (`prisma/seed.ts`): an out-of-scope
// finding a reviewer raised, filed by `review-protocol/follow-ups.ts` in the api.
export const REVIEW_FOLLOW_UPS_SYSTEM_ID = '00000000-0000-4000-8000-000000000305';
export const REVIEW_FOLLOW_UPS_SYSTEM_NAME = 'Review follow-ups';

// The line in a review follow-up's description after which the reviewer's own finding follows,
// verbatim to the end. Above it: the model-written summary and the obligation and step lines.
export const ORIGINAL_FINDING_MARKER = "Reviewer's original finding:";

export interface OriginalFindingSplit {
  // What stands above the marker line, its trailing whitespace trimmed.
  readonly summary: string;
  // Everything after the marker line's own line break, as stored: never rejoined or normalised.
  readonly original: string;
}

/**
 * A review follow-up's description split at its first marker line: a line starting at column 0
 * that is the marker, trailing whitespace (a CRLF's `\r` included) aside. A marker inside the
 * finding below it stays in `original`; a marker on the last line gives an empty `original`.
 * Null when no line is the marker — the description is shown whole.
 */
export function splitOriginalFinding(description: string): OriginalFindingSplit | null {
  let start = 0;
  for (;;) {
    const newline = description.indexOf('\n', start);
    const end = newline === -1 ? description.length : newline;
    if (description.slice(start, end).trimEnd() === ORIGINAL_FINDING_MARKER) {
      return {
        summary: description.slice(0, start).trimEnd(),
        original: newline === -1 ? '' : description.slice(newline + 1),
      };
    }
    if (newline === -1) return null;
    start = newline + 1;
  }
}

// A stable name for the change, unique per System or per person/customer; bots prefix it with their name
// (`models/fast-tier-fallback`). A new change takes a new key.
export const workItemProposalKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[\w./:-]+$/, 'A key is letters, digits and . / : _ -');

// `work_item_propose`: the draft, why, the key, which bot when Systems share one, and the change
// request it came from (its project is the work item's). Loose: a field its kind does not take is
// kept in the draft's description under "Other fields" (_plans/work-item-kind-fields.md).
export const workItemProposeInputSchema = z.looseObject({
  kind: workItemProposalKindSchema,
  ...workItemProposalDraftShape,
  rationale: z.string().trim().min(1).max(4000),
  key: workItemProposalKeySchema,
  proposedBy: z.string().trim().min(1).max(120).optional(),
  changeRequestId: z.uuid().optional(),
});
export type WorkItemProposeInput = z.infer<typeof workItemProposeInputSchema>;

// `work_item_proposals`: the caller's own, newest first.
export const workItemProposalsInputSchema = z.object({
  status: workItemProposalStatusSchema.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

// What a bot is answered: never the work item's title or text (arch.bot-integration — an ops tool
// returns no customer content). `link` opens it on the Work items page under its customer.
export const workItemProposalRefSchema = z.object({
  id: z.uuid(),
  key: z.string(),
  kind: workItemProposalKindSchema,
  status: workItemProposalStatusSchema,
  link: z.string(),
  // The filed work item's number (`TD-12`); null until it is filed.
  workItemRef: z.string().nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
});
export type WorkItemProposalRef = z.infer<typeof workItemProposalRefSchema>;

// ── the people's routes ──

export const capturedProposalIdeaSchema = z.object({ id: z.uuid(), title: z.string() });

export const workItemProposalSchema = z.object({
  captureAsIdea: z.literal(true).optional(),
  // A proposal filed as a work item when accepted: the project it is filed in unless the person
  // picks another.
  fileInProjectId: z.uuid().optional(),
  idea: capturedProposalIdeaSchema.optional(),
  id: z.uuid(),
  customerId: z.uuid(),
  kind: workItemProposalKindSchema,
  key: z.string(),
  status: workItemProposalStatusSchema,
  draft: workItemProposalDraftSchema,
  rationale: z.string(),
  changeRequestId: z.uuid().nullable(),
  // The change request's number (`CR-51`); null when it names none or the CR is gone.
  changeRequestRef: z.string().nullable(),
  proposer: proposalProposerSchema,
  proposedBy: z.string().nullable(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  note: z.string().nullable(),
  projectId: z.uuid().nullable(),
  workItemId: z.uuid().nullable(),
  workItemRef: z.string().nullable(),
  // An accept whose filing failed: why, until File it lands (failures-always-visible 2.6).
  filingError: z.string().nullable(),
  link: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type WorkItemProposalWire = z.infer<typeof workItemProposalSchema>;

// `open` is what waits on a person: pending, and accepted with no work item yet (File it).
export const workItemProposalListStatusSchema = z.enum(['open', 'pending', 'accepted', 'declined']);
export type WorkItemProposalListStatus = z.infer<typeof workItemProposalListStatusSchema>;

// A customer's list (`customerId`, `status`), or every proposal linked to one change request, in
// every status, under its own customer (`changeRequestId` — `customerId` optional, and when given
// it must be the change request's; `status` is not read).
export const workItemProposalListQuerySchema = z
  .object({
    customerId: z.uuid().optional(),
    changeRequestId: z.uuid().optional(),
    status: workItemProposalListStatusSchema.default('open'),
  })
  .refine((query) => query.customerId !== undefined || query.changeRequestId !== undefined, {
    message: 'customerId or changeRequestId is required',
    path: ['customerId'],
  });
export type WorkItemProposalListQuery = z.infer<typeof workItemProposalListQuerySchema>;

export const workItemProposalsResponseSchema = z.object({
  data: z.array(workItemProposalSchema),
});
export type WorkItemProposalsResponse = z.infer<typeof workItemProposalsResponseSchema>;

export const workItemProposalResponseSchema = z.object({ data: workItemProposalSchema });

// Accept: the project, when the draft's change request does not give one.
export const workItemProposalAcceptBodySchema = z.object({
  customerId: z.uuid(),
  projectId: z.uuid().optional(),
});
export type WorkItemProposalAcceptBody = z.infer<typeof workItemProposalAcceptBodySchema>;

export const workItemProposalDeclineBodySchema = z.object({
  customerId: z.uuid(),
  note: z.string().trim().max(2000).optional(),
});
export type WorkItemProposalDeclineBody = z.infer<typeof workItemProposalDeclineBodySchema>;

// Reconsider and File it name only the customer.
export const workItemProposalCustomerBodySchema = z.object({ customerId: z.uuid() });
export type WorkItemProposalCustomerBody = z.infer<typeof workItemProposalCustomerBodySchema>;

// An accept or a File it: the proposal, the work item it filed, and why the filing did not finish
// when it did not (the proposal stays accepted with no work item; File it files it).
export const workItemProposalFiledSchema = z.object({
  idea: capturedProposalIdeaSchema.optional(),
  proposal: workItemProposalSchema,
  workItem: z.object({ id: z.uuid(), displayNumber: z.string() }).nullable(),
  filingError: z.string().nullable(),
});
export type WorkItemProposalFiled = z.infer<typeof workItemProposalFiledSchema>;

export const workItemProposalFiledResponseSchema = z.object({ data: workItemProposalFiledSchema });
