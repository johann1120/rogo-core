// The bots' toolset (_plans/cr-retro/improvement-bot.md, phase 4; arch.bot-integration): Rogo's
// MCP server for Systems at `/api/mcp`. Each tool calls the service its route calls, behind the same
// customer guard; the System's own customer is implied, so no tool takes a `customerId`. The two
// that file (`work_item_create`, `finding_decide`) are the ones a bot gives only to a person's chat.
// `work_item_propose` files nothing: a proposal is inert until a person accepts it in Rogo
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.4).

import { z } from 'zod';
import { attachmentIdsSchema } from '../../work-tracking/attachments.js';
import {
  workItemProposalsInputSchema,
  workItemProposeInputSchema,
} from '../../work-tracking/work-items/proposals.js';
import {
  requestTypeSchema,
  severitySchema,
  techDebtCategorySchema,
  workItemFunctionalAreaSchema,
  workItemKindSchema,
  workItemStatusSchema,
} from '../../work-tracking/work-items/work-item.js';
import { runRecordChoiceSchema } from '../run-analysis/run-analysis.js';
import {
  FIXED_IN_ISSUE,
  findingDecisionSchema,
  findingFixedInSchema,
  findingProposalDraftSchema,
  fixedInMatchesDecision,
} from '../run-retrospectives/run-retrospectives.js';

const id = z.uuid();
const question = z.string().trim().min(1).max(4000);

export const runsRecentInputSchema = z.object({
  // Where the last call stopped (its `next`), or an ISO time; the last week by default.
  after: z.string().max(100).optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

export const runAuditInputSchema = z
  .object({
    changeRequestId: id.optional(),
    across: z.literal('customer').optional(),
    limit: z.number().int().min(1).max(200).default(50),
  })
  .refine(
    (input) => input.changeRequestId !== undefined || input.across === 'customer',
    'Name a change request or across: customer.',
  );

export const runAskInputSchema = z.object({
  changeRequestId: id,
  question,
  as: runRecordChoiceSchema.default('latest'),
});

export const runAnswerInputSchema = z.object({ analysisId: id });

export const retroFeedInputSchema = z.object({
  after: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(200).default(50),
});

export const retroReadInputSchema = z.object({ retrospectiveId: id });

export const retroRunInputSchema = z.object({
  changeRequestId: id,
  typeId: z.string().min(1).max(80),
  note: z
    .string()
    .trim()
    .max(2000)
    .optional()
    .describe('Added to the retrospective’s question; a new one is then always started.'),
});

export const retroFollowUpInputSchema = z.object({ retrospectiveId: id, question });

export const workItemsListInputSchema = z.object({
  kind: z.array(workItemKindSchema).optional(),
  // `open` is every status but done and canceled.
  status: z.union([z.literal('open'), z.array(workItemStatusSchema)]).optional(),
  // A number (`TD-12`, `#12`, `12`) or words of a title.
  q: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(500).default(100),
});

export const workItemReadInputSchema = z.object({ workItemId: id });

export const findingProposeInputSchema = z.object({
  findingId: id,
  rationale: z.string().trim().min(1).max(4000),
  draft: findingProposalDraftSchema.default({}),
});

// A Request, a Bug or Tech debt in the System's customer. Its project: `projectIds`, or the project
// of the repository the change request named was in. Loose: a field its kind does not take reaches
// the runner, which keeps it in the description under "Other fields" (_plans/work-item-kind-fields.md).
export const workItemCreateInputSchema = z.looseObject({
  kind: workItemKindSchema,
  title: z.string().trim().min(1).max(255),
  description: z.string().trim().min(1).max(20_000),
  changeRequestId: id.optional(),
  projectIds: z.array(id).max(20).optional(),
  // "Done when", one criterion per line. Every kind.
  acceptanceCriteria: z.string().max(20_000).optional(),
  // Tech debt: `cost` (required), `proposedFix`, `foundIn`, `category`.
  cost: z.string().max(4000).optional(),
  // Tech debt's and a Bug's: how it might be fixed.
  proposedFix: z.string().max(20_000).optional(),
  foundIn: z.string().max(255).optional(),
  category: techDebtCategorySchema.optional(),
  // A Bug: `expected` (required), `severity`, `steps`, `environment`, `evidence`, `proposedFix`.
  expected: z.string().max(20_000).optional(),
  severity: severitySchema.optional(),
  steps: z.string().max(20_000).optional(),
  environment: z.string().max(255).optional(),
  evidence: z.string().max(20_000).optional(),
  // A Request: `requestType`, `why`.
  requestType: requestTypeSchema.optional(),
  why: z.string().max(20_000).optional(),
  guidance: z.string().max(20_000).optional(),
  successMeasure: z.string().max(20_000).optional(),
  outOfScope: z.string().max(20_000).optional(),
  initiativeId: id.optional(),
  reporter: z.string().max(255).optional(),
  functionalAreas: z.array(workItemFunctionalAreaSchema).max(50).optional(),
  attachmentIds: attachmentIdsSchema
    .optional()
    .describe('Files already uploaded with file_upload to attach to it.'),
});

// A person's decision the bot was told (rule.bot-files-only-on-approval).
// A person's `fixed` names where (`fixedIn`); a System tells an accept or a "not now" only.
export const findingDecideInputSchema = z
  .object({
    findingId: id,
    decision: findingDecisionSchema,
    fixedIn: findingFixedInSchema.optional(),
    approvedBy: z.string().trim().min(1).max(200).optional(),
    workItemId: id.optional(),
    note: z.string().trim().max(2000).optional(),
  })
  .refine(fixedInMatchesDecision, FIXED_IN_ISSUE);

// Every tool, by name: what the toolset serves, and what its guard spec lists.
export const BOT_TOOL_INPUTS = {
  runs_recent: runsRecentInputSchema,
  run_audit: runAuditInputSchema,
  run_ask: runAskInputSchema,
  run_answer: runAnswerInputSchema,
  retro_feed: retroFeedInputSchema,
  retro_read: retroReadInputSchema,
  retro_run: retroRunInputSchema,
  retro_follow_up: retroFollowUpInputSchema,
  work_items_list: workItemsListInputSchema,
  work_item_read: workItemReadInputSchema,
  finding_propose: findingProposeInputSchema,
  work_item_create: workItemCreateInputSchema,
  finding_decide: findingDecideInputSchema,
  work_item_propose: workItemProposeInputSchema,
  work_item_proposals: workItemProposalsInputSchema,
} as const;

export type BotToolName = keyof typeof BOT_TOOL_INPUTS;

// The tools that file: a bot hands them only to a person's chat.
export const BOT_FILING_TOOLS: readonly BotToolName[] = ['work_item_create', 'finding_decide'];
