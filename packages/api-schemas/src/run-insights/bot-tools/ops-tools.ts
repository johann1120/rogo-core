// The ops toolset (_plans/cr-retro/hermes-bot-platform.md, 4.1, 5.2): Rogo's MCP server for the
// operator's ops bots at `/api/mcp/ops`. Rogo-wide facts, no customer's: what runs where and what
// it costs (the models bot), and what a release would ship into (the release bot). Only an
// operations System — registered, of no customer — calls it. Every tool but one only reads: none
// changes Rogo, releases or deploys. The one write is `work_item_propose`, which files nothing — a
// proposal waits in the System's proposals customer until a person accepts it
// (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.4). It also reads that customer's
// repositories — their ids, names and projects — with their effective assignments
// (`assignments_effective`, _plans/cr-retro/bots-as-general-tools.md 1.2).

import { z } from 'zod';
import {
  effectiveAssignmentsQuerySchema,
  upsertActivityAssignmentBodySchema,
} from '../../agent-execution/activity-assignment.js';
import { subscriptionFallbacksSchema, updateAgentBodySchema } from '../../agent-execution/agent.js';

import { subscriptionSchema } from '../../models/subscription.js';
import {
  siteCreateBodySchema,
  sitePersonEmailBodySchema,
  sitePersonInviteBodySchema,
} from '../../organization/identity/sites.js';
import { repositoryGitBodySchema } from '../../organization/repository.js';
import { deploymentInfoSchema, deploymentQuerySchema } from '../../platform/deployment.js';
import { systemStatusReportSchema } from '../../platform/system-status.js';
import {
  ticketBoardConnectInputSchema,
  ticketBoardDiscoverInputSchema,
  ticketBoardMapInputSchema,
  ticketBoardPreviewInputSchema,
  ticketBoardRunInputSchema,
  ticketBoardShowInputSchema,
} from '../../product/ticket-triage.js';
import {
  workItemProposalsInputSchema,
  workItemProposeInputSchema,
} from '../../work-tracking/work-items/proposals.js';
import {
  benchCancelInputSchema,
  benchCompareInputSchema,
  benchReportInputSchema,
  benchStartInputSchema,
  benchStatusInputSchema,
} from '../bench/bench-runs.js';

const providerId = z.string().trim().min(1).max(100);

export const providersListInputSchema = z.object({});

// What the provider says it serves now, each model marked whether an entry describes it — the
// models bot's "what is new".
export const providerModelsInputSchema = z.object({
  providerId,
  // Words of a served or display name; the first 50 matches.
  q: z.string().max(200).optional(),
});

export const providerHistoryInputSchema = z.object({ providerId });

export const agentsListInputSchema = z.object({});

// The global defaults: which agent each step runs, unless a customer, repository or change
// request overrides it.
export const assignmentsGlobalInputSchema = z.object({});

// What is in force on the proposals customer's repositories: each one's id, name and project, and
// per step the agent and the level it is set at. The subscription pairs' step rows are set on the
// repository, so they show here and not in `assignments_global`. A repository id names one of
// them; any other is refused.
export const assignmentsEffectiveInputSchema = z.object({
  // A person's customer; a System keeps its configured proposals customer.
  customerId: z.uuid().optional(),
  repositoryId: z.uuid().optional(),
});

export const subscriptionsListInputSchema = z.object({});

// What the audited runs sealed in a window cost, per step, model, harness and subscription.
export const runCostsInputSchema = z.object({
  // ISO times; the last 7 days by default.
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
});

// Every retrospective finding in a window, one short row each (_plans/retro-findings-tool.md, 4.1):
// across customers for a person holding `rogo.view` Rogo-wide, or one customer's.
export const retroFindingsInputSchema = z.object({
  // ISO times; the last 30 days by default.
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
  customerId: z.uuid().optional(),
  // `rogo` (every `rogo_*` target), `target` (every `target_*`), or one target (`rogo_prompt`).
  target: z.string().trim().min(1).max(40).optional(),
  severityAtLeast: z.enum(['minor', 'major', 'critical']).optional(),
  // Default true: no decision on the finding, and its scope decided nothing — or `fixed`, and
  // this run started after the fix.
  open: z.boolean().optional(),
  // Default 200, at most 500.
  limit: z.number().int().min(1).max(500).optional(),
  // The previous page's `next`.
  after: z.string().trim().min(1).max(80).optional(),
});
export type RetroFindingsInput = z.infer<typeof retroFindingsInputSchema>;

// The top improvements across retrospectives (_plans/tech-debt-from-retros/top-improvements-tool.md,
// 7.1): one suggestion run started, read, and the history of past runs.
export const improvementsSuggestInputSchema = z.object({
  // How many to suggest: 1–10, 3 by default.
  n: z.number().int().min(1).max(10).optional(),
  // ISO times: the retrospectives read; the last 30 days by default.
  since: z.iso.datetime({ offset: true }).optional(),
  until: z.iso.datetime({ offset: true }).optional(),
  // As `retro_findings`: `rogo`, `target` or one target.
  target: z.string().trim().min(1).max(40).optional(),
  customerId: z.uuid().optional(),
});
export type ImprovementsSuggestInput = z.infer<typeof improvementsSuggestInputSchema>;

export const improvementsReadInputSchema = z.object({
  // A run's id; the scope's latest by default.
  id: z.uuid().optional(),
});
export type ImprovementsReadInput = z.infer<typeof improvementsReadInputSchema>;

export const improvementsHistoryInputSchema = z.object({
  // Default 10, at most 50.
  limit: z.number().int().min(1).max(50).optional(),
  // The previous page's `next`.
  after: z.string().trim().min(1).max(80).optional(),
});
export type ImprovementsHistoryInput = z.infer<typeof improvementsHistoryInputSchema>;

export const systemStatusInputSchema = z.object({});

// What the api answering runs: its deploy SHA and its workflow task queue.
export const deployedInputSchema = z.object({});

// The settings registry read (model-step-tools 10.2): a setting found by its key or by words in
// its key and description, with its value in force at a scope and where it is changed.
export const settingsReadInputSchema = z
  .object({
    key: z.string().trim().min(1).max(200).optional(),
    // Words to find a setting by (`rounds`, `lint timeout`); every word must match.
    query: z.string().trim().min(2).max(200).optional(),
    // The scope the value is read at: a repository's (and its customer's), else the global one.
    repositoryId: z.uuid().optional(),
    // A change request's own frozen value, where the setting is frozen at its start.
    changeRequestId: z.uuid().optional(),
    limit: z.number().int().min(1).max(50).optional(),
  })
  .refine((input) => input.key !== undefined || input.query !== undefined, {
    message: 'Name a setting by `key`, or find one by `query`.',
  });
export type SettingsReadInput = z.infer<typeof settingsReadInputSchema>;

// A repository's git settings (`/api/repositories/:id/git`): read, and changed whole.
export const repoGitReadInputSchema = z.object({ repositoryId: z.uuid() }).strict();
export const repoGitSetInputSchema = repositoryGitBodySchema
  .extend({ repositoryId: z.uuid() })
  .strict();
export type RepoGitSetInput = z.infer<typeof repoGitSetInputSchema>;

const orgName = z.string().trim().min(1).max(255);
export const orgListInputSchema = z.object({}).strict();
export const clientCreateInputSchema = z.object({ name: orgName }).strict();
export const customerCreateInputSchema = z.object({ clientId: z.uuid(), name: orgName }).strict();
export const productCreateInputSchema = z.object({ customerId: z.uuid(), name: orgName }).strict();
export const siteListInputSchema = z.object({}).strict();
export const siteRegisterInputSchema = siteCreateBodySchema;
export const siteRemoveInputSchema = z.object({ siteId: z.uuid() }).strict();
export const sitePeopleInputSchema = z.object({ siteId: z.uuid() }).strict();
export const sitePersonInviteInputSchema = sitePersonInviteBodySchema.extend({ siteId: z.uuid() });
export const sitePersonRemoveInputSchema = z
  .object({ siteId: z.uuid(), personId: z.uuid() })
  .strict();
export const sitePersonEmailInputSchema = sitePersonEmailBodySchema.extend({
  siteId: z.uuid(),
  personId: z.uuid(),
});
export type SiteRegisterInput = z.infer<typeof siteRegisterInputSchema>;
export type SitePersonInviteInput = z.infer<typeof sitePersonInviteInputSchema>;
export type SitePersonEmailInput = z.infer<typeof sitePersonEmailInputSchema>;

// Which instance this is and the images rogo-admin has built, as `GET /api/deployment` answers it
// (its page, size and tracks; no web identity — a caller here is no web server).
export const deploymentInputSchema = deploymentQuerySchema.omit({ webSha: true });

// Every tool, by name: what the toolset serves, and what its spec lists.
const agentPatch = updateAgentBodySchema
  .extend({
    configuration: z
      .strictObject({
        profile: z.string().min(1),
        modelEntryId: z.uuid().nullable().optional(),
        fallbackEntryIds: z.array(z.uuid()).optional(),
        subscriptionFallbacks: subscriptionFallbacksSchema.optional(),
        maxBudgetUsd: z.number().nullable().optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
      })
      .optional(),
  })
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, 'Supply at least one agent setting.');

export const OPS_TOOL_INPUTS = {
  agent_settings: z.strictObject({ agentId: z.uuid() }),
  agent_update: z.strictObject({ agentId: z.uuid(), patch: agentPatch }),
  assignments_list: effectiveAssignmentsQuerySchema.strict(),
  assignment_set: upsertActivityAssignmentBodySchema
    .safeExtend({
      panelMemberIds: z.array(z.uuid()),
      source: z.literal('operator').optional(),
    })
    .strict(),
  assignment_remove: z.strictObject({ assignmentId: z.uuid() }),
  providers_list: providersListInputSchema,
  provider_models: providerModelsInputSchema,
  provider_history: providerHistoryInputSchema,
  agents_list: agentsListInputSchema,
  assignments_global: assignmentsGlobalInputSchema,
  assignments_effective: assignmentsEffectiveInputSchema,
  subscriptions_list: subscriptionsListInputSchema,
  run_costs: runCostsInputSchema,
  retro_findings: retroFindingsInputSchema,
  improvements_suggest: improvementsSuggestInputSchema,
  improvements_read: improvementsReadInputSchema,
  improvements_history: improvementsHistoryInputSchema,
  system_status: systemStatusInputSchema,
  deployed: deployedInputSchema,
  deployment: deploymentInputSchema,
  settings_read: settingsReadInputSchema,
  repo_git_read: repoGitReadInputSchema,
  repo_git_set: repoGitSetInputSchema,
  org_list: orgListInputSchema,
  client_create: clientCreateInputSchema,
  customer_create: customerCreateInputSchema,
  product_create: productCreateInputSchema,
  site_list: siteListInputSchema,
  site_register: siteRegisterInputSchema,
  site_remove: siteRemoveInputSchema,
  site_people: sitePeopleInputSchema,
  site_person_invite: sitePersonInviteInputSchema,
  site_person_remove: sitePersonRemoveInputSchema,
  site_person_email: sitePersonEmailInputSchema,
  ticket_board_connect: ticketBoardConnectInputSchema,
  ticket_board_show: ticketBoardShowInputSchema,
  ticket_board_discover: ticketBoardDiscoverInputSchema,
  ticket_board_map: ticketBoardMapInputSchema,
  ticket_board_preview: ticketBoardPreviewInputSchema,
  ticket_board_run: ticketBoardRunInputSchema,
  // The bench on this stack (_plans/post-deploy-bench.md 3.3): refused on production.
  bench_start: benchStartInputSchema,
  bench_status: benchStatusInputSchema,
  bench_report: benchReportInputSchema,
  bench_compare: benchCompareInputSchema,
  bench_cancel: benchCancelInputSchema,
  work_item_propose: workItemProposeInputSchema,
  work_item_proposals: workItemProposalsInputSchema,
} as const;

export type OpsToolName = keyof typeof OPS_TOOL_INPUTS;

// ── Results ─────────────────────────────────────────────────────────────────
// The results a reader outside the api parses (_plans/mvp-rework/14-skills-for-my-sessions.md,
// 3.1: the editor bridge's `answer_env`); the handlers are typed by them.

// What the api answering runs.
export const deployedResultSchema = z.object({
  // The commit it was built from; `unknown` when the deploy set none.
  deploySha: z.string(),
  // The workflow task queue its worker polls (`rogo-v<N>`).
  taskQueue: z.string(),
  apiVersion: z.string(),
});
export type DeployedResult = z.infer<typeof deployedResultSchema>;

// The instance and its image history: what `answer_env` labels the deployed commit from.
export const deploymentResultSchema = deploymentInfoSchema;
export type DeploymentResult = z.infer<typeof deploymentResultSchema>;

// Can this stack process work: the report `/api/system-status` serves.
export const systemStatusResultSchema = systemStatusReportSchema;
export type SystemStatusResult = z.infer<typeof systemStatusResultSchema>;

// This environment's subscriptions, as `/api/subscriptions` lists them.
export const subscriptionsListResultSchema = z.object({
  subscriptions: z.array(subscriptionSchema),
});
export type SubscriptionsListResult = z.infer<typeof subscriptionsListResultSchema>;

export const OPS_TOOL_RESULTS = {
  deployed: deployedResultSchema,
  deployment: deploymentResultSchema,
  system_status: systemStatusResultSchema,
  subscriptions_list: subscriptionsListResultSchema,
} as const satisfies Partial<Record<OpsToolName, z.ZodType>>;
