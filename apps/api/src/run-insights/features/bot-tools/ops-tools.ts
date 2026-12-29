// The ops toolset (_plans/cr-retro/hermes-bot-platform.md, 4.1, 5.2): Rogo-wide facts for the
// operator's ops bots — the models bot and the release bot — each a thin read through the service
// or port its route reads, never a store (`bot-tools-call-services-only`). Only an operations System
// reaches it (`allowsSystems({ operations: true })` on `/api/mcp/ops`). Nothing here changes Rogo:
// no tool edits a provider, an agent, an assignment or a subscription, and none releases or deploys.
// The bench tools (`bench_*`, post-deploy-bench 3.3) start and cancel a bench run on a non-production
// stack, which makes and cancels its own change requests; production serves none.
// A repository's git settings are read and changed here too (`repo_git_read`, `repo_git_set`), the
// change an editor's act, asked before it runs, through the one owner the Organisation page uses.
// The one other write is `work_item_propose` (_plans/cr-retro/bots-work-items-messaging-routines.md, 1.4):
// a proposal into the System's proposals customer, inert until a person accepts it there. Beyond
// that, of that customer it reads only its repositories — their ids, names and projects — with their
// effective assignments (`assignments_effective`, _plans/cr-retro/bots-as-general-tools.md 1.2). A
// customer's data stays out: costs are summed over steps and models, and a proposal is answered by its key,
// status and link, never its work item's text.

import {
  type agentsListInputSchema,
  type assignmentsEffectiveInputSchema,
  type DeployedResult,
  type DeploymentResult,
  type deploymentInputSchema,
  EDITOR_TOOL_INPUTS,
  type EditorToolName,
  type ImprovementsHistoryInput,
  type ImprovementsReadInput,
  type ImprovementsSuggestInput,
  OPS_TOOL_INPUTS,
  type OpsToolName,
  type providerHistoryInputSchema,
  type providerModelsInputSchema,
  type RepoGitSetInput,
  type RetroFindingsInput,
  type runCostsInputSchema,
  type SettingsReadInput,
  type SubscriptionsListResult,
  type SystemStatusResult,
} from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';
import type { z } from 'zod';
import {
  type EffectiveAssignment,
  resolveEffectiveForScope,
} from '../../../agent-execution/core/assignments/resolve-effective-for-scope.js';
import { agentTurnCapsAtGlobal } from '../../../agent-execution/core/domain/agent-turn-cap.js';
import { allExecutionProfiles } from '../../../agent-execution/core/domain/profile-catalog.js';
import { getActivityAssignmentService } from '../../../agent-execution/core/ports/ActivityAssignmentService.port.js';
import { getAgentService } from '../../../agent-execution/core/ports/AgentService.port.js';
import { setActivityAssignment } from '../../../agent-execution/features/activity-assignments/activity-assignments.routes.js';
import { updateAgentSettings } from '../../../agent-execution/features/agents/agents.routes.js';
import { activityTypeDefinition } from '../../../change-requests/core/activities/activity-types.js';
import { env } from '../../../env.js';
import { searchModels } from '../../../models/core/domain/providers/discovery.js';
import {
  getProviderAdmin,
  type ProviderView,
} from '../../../models/core/ports/ProviderAdmin.port.js';
import {
  getProviderDiscovery,
  ProviderUnreachableError,
} from '../../../models/core/ports/ProviderDiscovery.port.js';
import { listSubscriptions } from '../../../models/features/subscriptions/subscriptions.routes.js';
import { getOrgDirectory } from '../../../organization/core/ports/OrgDirectory.port.js';
import { readRepositoryGit } from '../../../organization/core/repository-git.js';
import {
  repositoryGitHttpError,
  saveRepositoryGit,
} from '../../../organization/features/repository-git/repository-git.routes.js';
import {
  type EditorTool,
  editorTools,
} from '../../../platform/core/agent-toolsets/EditorTools.port.js';
import type {
  CatalogTool,
  ToolMeta,
  Toolset,
} from '../../../platform/core/agent-toolsets/Toolsets.port.js';
import { getDeploymentInfo } from '../../../platform/core/deployment/DeploymentInfoService.js';
import { systemStatus } from '../../../platform/core/health/report.js';
import { getFrozenSettings } from '../../../platform/core/ports/FrozenSettings.port.js';
import { getSettings } from '../../../platform/core/ports/Settings.port.js';
import { settingsRead } from '../../../platform/core/settings/settings-read.js';
import { catalogTool, rowOf } from '../../../platform/features/mcp/catalog-tool.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { actorId, type SystemActor, type ToolCaller } from '../../../shared/core/domain/actor.js';
import type { Agent } from '../../../shared/core/domain/types.js';
import { HttpError } from '../../../shared/features/_shared/httpErrors.js';
import { API_VERSION } from '../../../version.js';
import {
  getImprovementSuggestionService,
  type SuggestionCaller,
  type SuggestionRefusal,
  SuggestionRefusedError,
} from '../../core/improvement-suggestions/ImprovementSuggestionService.js';
import { FINDING_TARGETS } from '../../core/run-analysis/domain/finding.js';
import type { FinalRecordsCursor } from '../../core/run-analysis/domain/scope.js';
import { getRunAnalysisService } from '../../core/run-analysis/RunAnalysisService.js';
import { getRunAuditService } from '../../core/run-audit/RunAuditService.js';
import {
  cursorOf,
  cursorText,
  type FindingsTarget,
  severitiesFrom,
} from '../../core/run-retrospectives/domain.js';
import {
  type FindingAcross,
  getRunRetrospectiveService,
} from '../../core/run-retrospectives/RunRetrospectiveService.js';
import {
  BENCH_TOOL_DESCRIPTIONS,
  benchCancel,
  benchCompare,
  benchReport,
  benchStart,
  benchStatus,
} from '../bench/bench-tools.js';
import {
  PROPOSALS_DESCRIPTION,
  PROPOSE_DESCRIPTION,
  workItemProposals,
  workItemPropose,
} from './proposals.js';

// An operations System: Rogo's own, of no customer — the only caller the toolset serves.
export type OpsSystem = SystemActor & { customerId: null };

// One tool as the catalog and the HTTP MCP hold it (`run` parses its arguments).
export interface OpsTool extends CatalogTool {
  readonly name: OpsToolName;
}

const notFound = (what: string): HttpError =>
  new HttpError(404, 'NOT_FOUND', `no ${what}`, undefined, { retriable: false });

// ── models ──

async function providerOr404(providerId: string): Promise<ProviderView> {
  const provider = await getProviderAdmin().findProvider(providerId);
  if (provider === null) throw notFound(`provider ${providerId}`);
  return provider;
}

// A provider and its entries as the bot needs them: no URL, account, headers or settings.
function providerFacts(provider: ProviderView): unknown {
  return {
    id: provider.id,
    kind: provider.kind,
    keyed: provider.keyed,
    keySet: getProviderDiscovery().keySet(provider.id),
    disabled: provider.disabled,
    entries: provider.entries
      .toSorted((a, b) => a.label.localeCompare(b.label))
      .map((entry) => ({
        id: entry.id,
        servedName: entry.servedName,
        label: entry.label,
        family: entry.family,
        contextWindow: entry.contextWindow,
        levels: [...entry.levels],
        disabled: entry.disabled,
        agentCount: entry.agentCount,
      })),
  };
}

async function providersList(): Promise<unknown> {
  const providers = await getProviderAdmin().list();
  return {
    providers: providers
      .toSorted((a, b) => a.id.localeCompare(b.id))
      .map((provider) => providerFacts(provider)),
  };
}

async function providerModels(
  _caller: ToolCaller,
  { providerId, q }: z.infer<typeof providerModelsInputSchema>,
): Promise<unknown> {
  const provider = await providerOr404(providerId);
  if (provider.baseURL === null) {
    throw new HttpError(
      400,
      'NO_URL',
      `Provider '${providerId}' has no URL on this box.`,
      undefined,
      {
        retriable: false,
      },
    );
  }
  try {
    const served = await getProviderDiscovery().models({ ...provider, baseURL: provider.baseURL });
    const entered = new Set(provider.entries.map((entry) => entry.servedName));
    return {
      models: searchModels(served, q).map((model) => ({
        ...model,
        entered: entered.has(model.servedName),
      })),
    };
  } catch (error) {
    if (!(error instanceof ProviderUnreachableError)) throw error;
    throw new HttpError(502, 'PROVIDER_UNREACHABLE', error.message, undefined, {
      retriable: true,
      cause: error,
    });
  }
}

const HISTORY_LIMIT = 50;

async function providerHistory(
  _caller: ToolCaller,
  { providerId }: z.infer<typeof providerHistoryInputSchema>,
): Promise<unknown> {
  await providerOr404(providerId);
  const changes = await getProviderAdmin().history(providerId, HISTORY_LIMIT);
  return {
    changes: changes.map((change) => ({
      eventType: change.eventType,
      at: change.at.toISOString(),
      userId: change.userId,
      data: change.data,
    })),
  };
}

const PAGE = 100;

async function allAgents(): Promise<Agent[]> {
  const agents: Agent[] = [];
  let cursor: string | null = null;
  do {
    const page = await getAgentService().list({
      limit: PAGE,
      ...(cursor !== null && { cursor }),
    });
    agents.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor !== null);
  return agents;
}

async function agentsList(
  _caller: ToolCaller,
  _args: z.infer<typeof agentsListInputSchema>,
): Promise<unknown> {
  const [agents, capOf] = await Promise.all([allAgents(), agentTurnCapsAtGlobal()]);
  return {
    agents: agents.map((agent) => ({
      id: agent.id,
      name: agent.name,
      type: agent.type,
      harness: agent.harness,
      model: agent.model,
      modelLabel: agent.modelLabel ?? null,
      modelEntryId: agent.modelEntryId ?? null,
      fallbackEntryIds: [...(agent.fallbackEntryIds ?? [])],
      subscriptionFallbacks: [...(agent.subscriptionFallbacks ?? [])],
      mode: agent.mode,
      effort: agent.effort,
      fast: agent.fast ?? false,
      // The cap its runs are held to at global scope, and the setting it comes from (3.3).
      ...capOf(agent),
      isActive: agent.isActive,
      disabledReason: agent.disabledReason ?? null,
    })),
  };
}

// An agent's name by its id; null for none or one that is gone.
function namerOf(agents: readonly Agent[]): (agentId: string | null) => string | null {
  const names = new Map(agents.map((agent) => [agent.id, agent.name]));
  return (agentId) => (agentId === null ? null : (names.get(agentId) ?? null));
}

async function assignmentsGlobal(): Promise<unknown> {
  const [effective, agents] = await Promise.all([
    resolveEffectiveForScope('global', null),
    allAgents(),
  ]);
  const nameOf = namerOf(agents);
  return {
    assignments: (effective?.rows ?? []).map((row) => ({
      activityType: row.activityType,
      stage: row.stage,
      agentId: row.effective?.agentId ?? null,
      agent: nameOf(row.effective?.agentId ?? null),
      levels: row.levels.map((level) => ({
        level: level.level,
        agentId: level.effective?.agentId ?? null,
        agent: nameOf(level.effective?.agentId ?? null),
      })),
    })),
  };
}

// The customer an operations System's proposals go to, and so the one whose repositories it reads.
function proposalsCustomerOf(system: SystemActor): string {
  const customerId = system.proposesForCustomerId ?? null;
  if (customerId === null) {
    throw new HttpError(
      403,
      'NO_PROPOSALS_CUSTOMER',
      `${system.name} has no customer its proposals go to: set "Proposals go to" on the Systems page.`,
      undefined,
      { retriable: false },
    );
  }
  return customerId;
}

// What is in force on each of the proposals customer's repositories — or the one named — per step:
// the agent and where it is set (`repository`, or inherited from `customer`, `client`, `global`).
// Of the customer only each repository's id, name and project.
async function assignmentsEffective(
  caller: ToolCaller,
  {
    customerId: requestedCustomerId,
    repositoryId,
  }: z.infer<typeof assignmentsEffectiveInputSchema>,
): Promise<unknown> {
  const customerId =
    caller.kind === 'system'
      ? proposalsCustomerOf(caller)
      : (caller.customerId ?? requestedCustomerId ?? null);
  if (customerId === null) {
    throw new HttpError(
      403,
      'NO_CUSTOMER',
      'Name a customer to read its effective assignments.',
      undefined,
      { retriable: false },
    );
  }
  if (
    caller.kind === 'system' &&
    requestedCustomerId !== undefined &&
    requestedCustomerId !== customerId
  ) {
    throw new HttpError(
      403,
      'OUTSIDE_CUSTOMER',
      'A System reads effective assignments only in its configured proposals customer.',
      undefined,
      { retriable: false },
    );
  }
  const [repositories, agents] = await Promise.all([
    getOrgDirectory().repositoriesOfCustomer(customerId),
    allAgents(),
  ]);
  const named =
    repositoryId === undefined
      ? repositories
      : repositories.filter((repository) => repository.id === repositoryId);
  if (repositoryId !== undefined && named.length === 0) {
    // An unknown repository and another customer's answer alike.
    throw new HttpError(
      403,
      'OUTSIDE_CUSTOMER',
      caller.kind === 'system'
        ? `Repository ${repositoryId} is not one of the customer ${caller.name}'s proposals go to.`
        : `Repository ${repositoryId} is not one of the named customer's repositories.`,
      undefined,
      { retriable: false },
    );
  }
  const nameOf = namerOf(agents);
  const at = (effective: EffectiveAssignment | null) => ({
    agentId: effective?.agentId ?? null,
    agent: nameOf(effective?.agentId ?? null),
    from: effective?.from ?? null,
  });
  return {
    repositories: await Promise.all(
      named
        .toSorted((a, b) => a.name.localeCompare(b.name))
        .map(async (repository) => {
          const effective = await resolveEffectiveForScope('repository', repository.id);
          return {
            id: repository.id,
            name: repository.name,
            projectId: repository.projectId,
            rows: (effective?.rows ?? []).map((row) => ({
              activityType: row.activityType,
              stage: row.stage,
              ...at(row.effective),
              levels: row.levels.map((level) => ({ level: level.level, ...at(level.effective) })),
            })),
          };
        }),
    ),
  };
}

async function subscriptionsList(): Promise<SubscriptionsListResult> {
  return { subscriptions: await listSubscriptions() };
}

// ── costs ──

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const RECORDS_PAGE = 100;
// A window wider than this many records is cut short, and says so.
const RECORDS_MAX = 2000;
const COST_METRICS = new Set([
  'cost_usd',
  'tokens_in',
  'tokens_cached',
  'tokens_out',
  'attempts',
  'retries',
  'redos',
  'wall_ms',
  'unpriced_sessions',
  // run.numbers@2 (audit@10, CR-17): charged apart from estimated, subscription sessions with no
  // price, and sessions whose cache is unknown.
  'cost_usd_charged',
  'cost_usd_estimated',
  'unpriced_subscription_sessions',
  'tokens_cached_unknown_sessions',
]);

// A group's split is known only when its audit holds both halves — a pair of zeros included.
const SPLIT = ['cost_usd_charged', 'cost_usd_estimated'] as const;

interface CostNumber {
  scope: string;
  key: string;
  metric: string;
  value: number;
}

function windowOf({ since, until }: z.infer<typeof runCostsInputSchema>): { from: Date; to: Date } {
  const to = until === undefined ? new Date() : new Date(until);
  const from = since === undefined ? new Date(to.getTime() - WEEK_MS) : new Date(since);
  if (from >= to) {
    throw new HttpError(400, 'VALIDATION_FAILED', '`since` must be before `until`.', undefined, {
      retriable: false,
    });
  }
  return { from, to };
}

// The final records sealed in the window, oldest first, at most RECORDS_MAX of them.
async function recordsIn(from: Date, to: Date): Promise<{ ids: string[]; truncated: boolean }> {
  const analysis = getRunAnalysisService();
  const ids: string[] = [];
  let cursor: FinalRecordsCursor | null = { since: from };
  while (cursor !== null) {
    const page = await analysis.finalRecordsSince(cursor, RECORDS_PAGE);
    for (const record of page.records) {
      if (record.createdAt >= to) return { ids, truncated: false };
      if (ids.length === RECORDS_MAX) return { ids, truncated: true };
      ids.push(record.recordId);
    }
    cursor = page.next;
  }
  return { ids, truncated: false };
}

function addTo(totals: Map<string, CostNumber>, number: CostNumber): void {
  const id = `${number.scope}\n${number.key}\n${number.metric}`;
  const total = totals.get(id);
  if (total === undefined) totals.set(id, { ...number });
  else total.value += number.value;
}

// Adds one audit's numbers, group by group (CR-17). A group whose audit holds the split adds it
// and counts in `runs_split`. One whose audit predates it (audit@9 and before) counts in
// `runs_unsplit`, its dollars in `cost_usd_unsplit` and its cached tokens in
// `tokens_cached_legacy` (request-reported, not verified complete) — never in a split half, so a
// missing split never reads as zero charged. Per group, cost_usd = charged + estimated + unsplit.
// Returns whether the audit's run group carries the split.
function addCosts(totals: Map<string, CostNumber>, numbers: readonly CostNumber[]): boolean {
  let runSplit = false;
  for (const group of groupsOf(numbers)) {
    const split = addGroup(totals, group);
    if (group.some((n) => n.scope === 'run' && n.key === 'run')) runSplit = split;
  }
  return runSplit;
}

// One audit's numbers by (scope, key).
function groupsOf(numbers: readonly CostNumber[]): CostNumber[][] {
  const groups = new Map<string, CostNumber[]>();
  for (const number of numbers) {
    const id = `${number.scope}\n${number.key}`;
    const list = groups.get(id);
    if (list === undefined) groups.set(id, [number]);
    else list.push(number);
  }
  return [...groups.values()];
}

// Adds one group of one audit; whether it carried the split.
function addGroup(totals: Map<string, CostNumber>, group: readonly CostNumber[]): boolean {
  const [first] = group;
  if (first === undefined) return false;
  const split = SPLIT.every((metric) => group.some((n) => n.metric === metric));
  const { scope, key } = first;
  addTo(totals, { scope, key, metric: split ? 'runs_split' : 'runs_unsplit', value: 1 });
  for (const number of group) {
    if (COST_METRICS.has(number.metric)) addTo(totals, legacyOf(number, split));
    if (!split && number.metric === 'cost_usd') {
      addTo(totals, { ...number, metric: 'cost_usd_unsplit' });
    }
  }
  return split;
}

// A legacy group's cached tokens are request-reported evidence, kept apart from verified ones.
function legacyOf(number: CostNumber, split: boolean): CostNumber {
  return !split && number.metric === 'tokens_cached'
    ? { ...number, metric: 'tokens_cached_legacy' }
    : number;
}

// Dollars to the cent, as the window's line words them.
function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

// The window's dollars in one line (tokens-and-cost-everywhere 5.5): charged, estimated
// (API-equivalent, list price) and unsplit named apart, so an audit from before the split is never
// read as charged, and the sessions with no price — on a key route a gap, on a subscription by
// design — said as such.
function costSentence(runs: number, totals: ReadonlyMap<string, CostNumber>): string {
  // The run group: every audit version counts each of these on it, a 0 included.
  const at = (metric: string): number => totals.get(['run', 'run', metric].join('\n'))?.value ?? 0;
  const estimated = at('cost_usd_estimated');
  const unsplit = at('cost_usd_unsplit');
  const parts = [
    `${dollars(at('cost_usd_charged'))} charged`,
    `${estimated > 0 ? '~' : ''}${dollars(estimated)} estimated (API-equivalent, list price)`,
    ...(unsplit > 0
      ? [`${dollars(unsplit)} unsplit (audited before the split: neither charged nor estimated)`]
      : []),
  ];
  const unpriced = [
    at('unpriced_sessions') > 0
      ? countOf(at('unpriced_sessions'), 'unpriced key-route session')
      : '',
    at('unpriced_subscription_sessions') > 0
      ? countOf(at('unpriced_subscription_sessions'), 'unpriced subscription session')
      : '',
  ].filter((note) => note !== '');
  const total = `${estimated > 0 ? '~' : ''}${dollars(at('cost_usd'))}`;
  const noted = unpriced.length === 0 ? '' : `; ${unpriced.join(', ')}`;
  return `${countOf(runs, 'run')}: ${total} — ${parts.join(', ')}${noted}.`;
}

// What the audited final records sealed in the window add up to, per step, model, harness and
// subscription — summed over every customer's runs, naming none.
async function runCosts(
  _caller: ToolCaller,
  args: z.infer<typeof runCostsInputSchema>,
): Promise<unknown> {
  const { from, to } = windowOf(args);
  const { ids, truncated } = await recordsIn(from, to);
  const audits = getRunAuditService();
  const totals = new Map<string, CostNumber>();
  let runs = 0;
  let splitRuns = 0;
  for (const recordId of ids) {
    // Each record's latest audit once: a rebuild replaces its contribution, never adds to it.
    const audit = await audits.latestOf(recordId);
    if (audit === null) continue;
    runs += 1;
    if (addCosts(totals, audit.numbers)) splitRuns += 1;
  }
  return {
    says: costSentence(runs, totals),
    since: from.toISOString(),
    until: to.toISOString(),
    runs,
    // Of the runs, those whose audit splits charged from estimated (audit@10 and later), and the
    // legacy ones whose dollars are only in cost_usd_unsplit.
    splitRuns,
    legacyRuns: runs - splitRuns,
    unaudited: ids.length - runs,
    truncated,
    numbers: [...totals.values()].toSorted(
      (a, b) =>
        a.scope.localeCompare(b.scope) ||
        a.key.localeCompare(b.key) ||
        a.metric.localeCompare(b.metric),
    ),
  };
}

// ── retrospective findings (_plans/retro-findings-tool.md, 4.4) ──

const RETRO_WINDOW_MS = 30 * 24 * 60 * 60_000;
const RETRO_LIMIT = 200;

const invalid = (message: string): HttpError =>
  new HttpError(400, 'VALIDATION_FAILED', message, undefined, { retriable: false });

function findingsTargetOf(target: string | undefined): FindingsTarget | undefined {
  if (target === undefined) return undefined;
  if (target === 'rogo' || target === 'target') return target;
  const known = FINDING_TARGETS.find((t) => t === target);
  if (known === undefined) {
    throw invalid(`\`target\` is rogo, target or one of ${FINDING_TARGETS.join(', ')}.`);
  }
  return known;
}

// Every retrospective finding in a window, one short row each: a person's read across customers
// (`rogo.view` Rogo-wide, `rogo-x`). A System is refused before anything is read: `/api/mcp/ops`
// serves every row to an operations System, and `rule.systems-default-deny` lets it reach no
// customer's findings. A caller pinned to a customer (a full-access Ask in one) reads that
// customer's only.
async function retroFindings(caller: ToolCaller, args: RetroFindingsInput): Promise<unknown> {
  if (caller.kind === 'system') {
    throw new HttpError(
      403,
      'SYSTEMS_NOT_ALLOWED',
      'retro_findings is a person’s read across customers; a System reads its own customer’s retrospectives with retro_feed and retro_read',
      undefined,
      { retriable: false },
    );
  }
  const pinned = caller.customerId ?? null;
  if (pinned !== null && args.customerId !== undefined && args.customerId !== pinned) {
    throw new HttpError(
      403,
      'OUTSIDE_CUSTOMER',
      'this conversation reads its own customer’s findings',
      undefined,
      {
        retriable: false,
      },
    );
  }
  const customerId = args.customerId ?? pinned ?? undefined;
  // No `until`: up to now, a finding written in this very millisecond included.
  const until = args.until === undefined ? undefined : new Date(args.until);
  const end = until ?? new Date();
  const since =
    args.since === undefined ? new Date(end.getTime() - RETRO_WINDOW_MS) : new Date(args.since);
  if (since >= end) throw invalid('`since` must be before `until`.');
  const after = args.after === undefined ? undefined : (cursorOf(args.after) ?? undefined);
  if (args.after !== undefined && after === undefined) {
    throw invalid('`after` is the `next` a previous page gave.');
  }
  const target = findingsTargetOf(args.target);
  const page = await getRunRetrospectiveService().findingsAcross({
    since,
    ...(until !== undefined && { until }),
    ...(customerId !== undefined && { customerId }),
    ...(target !== undefined && { target }),
    ...(args.severityAtLeast !== undefined && {
      severities: severitiesFrom(args.severityAtLeast),
    }),
    open: args.open ?? true,
    limit: args.limit ?? RETRO_LIMIT,
    ...(after !== undefined && { after }),
  });
  return {
    since: since.toISOString(),
    until: end.toISOString(),
    customerId: customerId ?? null,
    findings: page.rows.map((row) => retroFindingRow(row)),
    next: page.next === null ? null : cursorText(page.next),
    truncated: page.truncated,
  };
}

// A finding as `retro_findings` lists it: the row without what the improvement suggestions read
// (top-improvements-tool 4.1), so the tool's output is the one it always was.
const SUGGESTION_FIELDS: ReadonlySet<string> = new Set([
  'recordId',
  'fingerprint',
  'evidencePaths',
  'targetHead',
] satisfies (keyof FindingAcross)[]);

function retroFindingRow(
  row: FindingAcross,
): Omit<FindingAcross, 'recordId' | 'fingerprint' | 'evidencePaths' | 'targetHead'> {
  return Object.fromEntries(
    Object.entries(row).filter(([field]) => !SUGGESTION_FIELDS.has(field)),
  ) as Omit<FindingAcross, 'recordId' | 'fingerprint' | 'evidencePaths' | 'targetHead'>;
}

// ── improvement suggestions (_plans/tech-debt-from-retros/top-improvements-tool.md, 7.2) ──

const SUGGESTION_STATUS: Record<SuggestionRefusal, number> = {
  SYSTEMS_NOT_ALLOWED: 403,
  OUTSIDE_CUSTOMER: 403,
  NOT_FOUND: 404,
  IN_PROGRESS: 409,
  VALIDATION_FAILED: 400,
};

// The caller as the service takes it: a person, pinned to the customer of their conversation or
// of this one editor call. A System is refused before anything is read: the suggestions read every
// customer's findings, and `rule.systems-default-deny` lets an operations System reach none.
function suggestionCaller(caller: ToolCaller): SuggestionCaller {
  if (caller.kind === 'system') {
    throw new HttpError(
      403,
      'SYSTEMS_NOT_ALLOWED',
      'improvement suggestions are a person’s read across customers, never a System’s',
      undefined,
      { retriable: false },
    );
  }
  return { id: actorId(caller), system: false, pinnedCustomerId: caller.customerId ?? null };
}

async function suggestionCall<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SuggestionRefusedError) {
      throw new HttpError(SUGGESTION_STATUS[error.code], error.code, error.message, undefined, {
        retriable: error.code === 'IN_PROGRESS',
        cause: error,
      });
    }
    throw error;
  }
}

async function improvementsSuggest(
  caller: ToolCaller,
  args: ImprovementsSuggestInput,
): Promise<unknown> {
  const who = suggestionCaller(caller);
  const target = findingsTargetOf(args.target);
  const started = await suggestionCall(() =>
    getImprovementSuggestionService().start(
      {
        ...(args.n !== undefined && { n: args.n }),
        ...(args.since !== undefined && { since: new Date(args.since) }),
        ...(args.until !== undefined && { until: new Date(args.until) }),
        ...(target !== undefined && { target }),
        ...(args.customerId !== undefined && { customerId: args.customerId }),
      },
      who,
    ),
  );
  const { suggestion } = started;
  return {
    id: suggestion.id,
    created: started.created,
    customerId: suggestion.customerId,
    params: suggestion.params,
    candidates: {
      given: suggestion.candidates.given.length,
      counted: suggestion.candidates.counted,
    },
    analysisId: suggestion.analysisId,
    says:
      suggestion.analysisId === null
        ? 'No open retrospective finding in the window: nothing to suggest.'
        : 'Started: a model weighs the candidates in the background (minutes). Read it with improvements_read.',
  };
}

function improvementsRead(caller: ToolCaller, args: ImprovementsReadInput): Promise<unknown> {
  const who = suggestionCaller(caller);
  return suggestionCall(() => getImprovementSuggestionService().read(args.id, who));
}

function improvementsHistory(caller: ToolCaller, args: ImprovementsHistoryInput): Promise<unknown> {
  const who = suggestionCaller(caller);
  return suggestionCall(() =>
    getImprovementSuggestionService().history(
      {
        ...(args.limit !== undefined && { limit: args.limit }),
        ...(args.after !== undefined && { after: args.after }),
      },
      who,
    ),
  );
}

// ── release ──

async function systemStatusRead(): Promise<SystemStatusResult> {
  return systemStatus(API_VERSION);
}

// The settings registry read (model-step-tools 10.2): one call into `settings-read.ts`.
function settingsReadTool(_caller: ToolCaller, args: SettingsReadInput): Promise<unknown> {
  return settingsRead({ settings: getSettings(), frozen: getFrozenSettings() }, args);
}

function repoGitRead(_caller: ToolCaller, args: { repositoryId: string }): Promise<unknown> {
  return readRepositoryGit(args.repositoryId).catch((error: unknown) => {
    throw repositoryGitHttpError(error);
  });
}

function repoGitSet(_caller: ToolCaller, args: RepoGitSetInput): Promise<unknown> {
  const { repositoryId, ...body } = args;
  return saveRepositoryGit(repositoryId, body).catch((error: unknown) => {
    throw repositoryGitHttpError(error);
  });
}

function deployed(): Promise<DeployedResult> {
  return Promise.resolve({
    deploySha: env.DEPLOY_SHA,
    taskQueue: env.TEMPORAL_TASK_QUEUE,
    apiVersion: API_VERSION,
  });
}

// The read `GET /api/deployment` makes, with no web identity: what this api runs against the
// snapshot rogo-admin wrote onto the box (a file, never a call to the admin).
function deployment(
  _caller: ToolCaller,
  args: z.infer<typeof deploymentInputSchema>,
): Promise<DeploymentResult> {
  return getDeploymentInfo().read(args);
}

// ── the toolset ──

function operatorOnly<N extends OpsToolName>(
  name: N,
  run: (input: z.infer<(typeof OPS_TOOL_INPUTS)[N]>) => Promise<unknown>,
): ReadRunner {
  return async (caller, input) => {
    if (caller.kind === 'system')
      throw new HttpError(403, 'FORBIDDEN', `${name} requires a Rogo administrator.`);
    return run(input);
  };
}

type Runner = (system: OpsSystem, args: never) => Promise<unknown>;
// A read every caller may make (its row is `callers: 'any'`).
type ReadRunner = (caller: ToolCaller, args: never, viewer: Viewer) => Promise<unknown>;

type OwnToolName = Exclude<OpsToolName, EditorToolName>;

const TOOLS: Record<OwnToolName, { description: string; run: Runner | ReadRunner }> = {
  providers_list: {
    description:
      'Every model provider and its model entries: kind, whether its key is set, disabled, and how many agents run each entry.',
    run: providersList,
  },
  provider_models: {
    description:
      'What a provider says it serves now (searched, at most 50), each marked `entered` when a model entry already describes it — what is new.',
    run: providerModels,
  },
  provider_history: {
    description: "A provider's and its entries' last 50 changes, newest first.",
    run: providerHistory,
  },
  agent_settings: {
    description:
      'Read one agent and the execution profiles available for a change. Use agents_list for IDs and providers_list for model entries.',
    run: operatorOnly('agent_settings', async ({ agentId }) => {
      const agent = await getAgentService().findById(agentId);
      if (!agent) throw notFound('agent');
      return { agent, profiles: allExecutionProfiles() };
    }),
  },
  agent_update: {
    description:
      'Edit one existing agent across its assignments. Read agent_settings first. Supply only changed fields. A configuration replaces the complete profile settings including fallback chains, parameters and budget. With a profile, omitted effort takes its default.',
    run: operatorOnly('agent_update', ({ agentId, patch }) => updateAgentSettings(agentId, patch)),
  },
  assignments_list: {
    description:
      'Read exact assignment rows and their IDs alongside effective inherited choices for one scope. Omit scopeId for global.',
    run: operatorOnly('assignments_list', async ({ scopeLevel, scopeId }) => {
      const resolved = await resolveEffectiveForScope(scopeLevel, scopeId ?? null);
      if (!resolved) throw notFound(scopeLevel);
      const assignments = await getActivityAssignmentService().listByScopeRefs([
        { scopeLevel, scopeId: scopeId ?? null },
      ]);
      return { assignments, effective: resolved.rows };
    }),
  },
  assignment_set: {
    description:
      'Replace one activity assignment at a scope and assurance level. Read assignments_list first. Use null scopeId for global, null assuranceLevel for all levels. Supply the full ordered panelMemberIds or [] for a single agent. Null agentId explicitly skips the activity.',
    run: operatorOnly('assignment_set', async (input) => {
      if (!activityTypeDefinition(input.activityType)) throw notFound('activity');
      if (input.agentId && !(await getAgentService().findById(input.agentId)))
        throw notFound('agent');
      if (!(await resolveEffectiveForScope(input.scopeLevel, input.scopeId)))
        throw notFound(input.scopeLevel);
      return setActivityAssignment(input);
    }),
  },
  assignment_remove: {
    description:
      'Remove the exact assignment row named by assignments_list. This restores inheritance where available and may leave a global activity unassigned.',
    run: operatorOnly('assignment_remove', async ({ assignmentId }) => {
      await getActivityAssignmentService().delete(assignmentId);
      return { assignmentId, removed: true };
    }),
  },
  agents_list: {
    description:
      'Every agent: its harness, model and model entry, the entries and subscriptions it fails over to, mode, effort, and the turn cap its runs are held to at global scope with the setting it comes from (maxTurns, maxTurnsSetting; null for none).',
    run: agentsList,
  },
  assignments_global: {
    description:
      'Which agent each step runs by default (the global assignments), and the assurance levels that run another.',
    run: assignmentsGlobal,
  },
  assignments_effective: {
    description:
      'What is in force on a customer’s repositories (or the one repositoryId names): repository id, name and projectId, and per step the agent, assurance levels and the level that sets them. A person names customerId; a System keeps its configured proposals customer. Repository rows include subscription pairs and inherit customer, client and global defaults.',
    run: assignmentsEffective,
  },
  subscriptions_list: {
    description:
      "This environment's subscriptions: enabled, logged in, their usage, cooldown and the slots held.",
    run: subscriptionsList,
  },
  run_costs: {
    description:
      'What the audited runs sealed in a window cost and used, summed per step, model, harness and subscription (the last 7 days by default). cost_usd = cost_usd_charged (billed on a key route) + cost_usd_estimated (API-equivalent at list price, for work on a plan) + cost_usd_unsplit (runs audited before the split, counted in runs_unsplit and legacyRuns); a rebuild cannot recover a price, cached count or auth mode a sealed record lacks.',
    run: runCosts,
  },
  retro_findings: {
    description:
      'Every retrospective finding in a window, one short row each, across customers: the run’s Rogo SHAs, decisions and recurrence. Drill into one with retro_read. The last 30 days and open findings by default (`open: false` lists decided ones too); `target` is rogo, target or one target; `severityAtLeast`; `customerId` for one customer’s; `limit` (200, at most 500) and `after` (the previous page’s `next`). Findings recur under one `key` across types; compare a row’s `rogoShas` with today’s code (`git log <sha>..HEAD`) to judge whether it still holds.',
    run: retroFindings,
  },
  improvements_suggest: {
    description:
      'Start one run that suggests the top N things to improve (`n`, 3 by default, at most 10), read across the retrospectives of a window (the last 30 days by default; `since`, `until`, `target` as retro_findings, `customerId` for one customer’s): open findings grouped and ranked, weighed by a model against open work items, change requests in flight, commits since each was last seen and Rogo’s current code. It files nothing. One run at a time per scope: while one is going you get that one (`created: false`). It answers the run’s id at once; the answer takes minutes — read it with improvements_read.',
    run: improvementsSuggest,
  },
  improvements_read: {
    description:
      'A suggestion run (the latest by default, or `id`): its state, the top N — each with why, the suggested change, and the findings and change requests it covers — and what was left out and why (covered by a work item or a change request in flight, or stopped after a commit, each naming it). Call again until `state` is answered or failed.',
    run: improvementsRead,
  },
  improvements_history: {
    description:
      'Past suggestion runs, newest first: when, how many were asked for, the state and the top titles of each. `limit` (10, at most 50) and `after` (the previous page’s `next`).',
    run: improvementsHistory,
  },
  system_status: {
    description:
      'Can this stack process work: the overall status and every check, with what is wrong.',
    run: systemStatusRead,
  },
  deployed: {
    description: 'What the api answering runs: its deploy SHA and its workflow task queue.',
    run: deployed,
  },
  settings_read: {
    description:
      'A Rogo setting by its `key`, or found by words in its key and description (`query`: "rounds", "lint timeout"): what it is, its default and bounds, the value in force at the scope (a `repositoryId`, which takes its customer\'s and the global values under it; else the global one) and where that value comes from, a change request\'s frozen value (`changeRequestId`) where the setting is frozen at its start, and where it is changed.',
    run: settingsReadTool,
  },
  repo_git_read: {
    description:
      "A repository's git settings: the branch its change requests are cut from and land on (`targetBranch`), who Rogo's commits there are by (`authorName`, `authorEmail`; both null: Rogo Bot), and the folder its CR branches are cut under (`crBranchPrefix`, branches named `<prefix>/cr-<n>-<slug>`).",
    run: repoGitRead,
  },
  repo_git_set: {
    description:
      "Change a repository's git settings, all four at once (read them with repo_git_read first): `targetBranch`, `authorName` and `authorEmail` (both or neither; null: Rogo Bot), `crBranchPrefix`; and optionally `allowDirectMerge` (true: a change request a person approved lands on the target branch itself; false: it stops at its pushed branch or a pull request; left out: kept). Every other setting is kept. Applies to change requests created after it; one already started keeps its branch, but `allowDirectMerge` is read when each change request closes. A new targetBranch refreshes the repository's code map at once (read it with plan_context): push the branch first, or the map reads unreadable until it is there. A value git cannot carry is refused, naming the field.",
    run: repoGitSet,
  },
  deployment: {
    description:
      "Which instance this is and the images rogo-admin has built, newest first (a page of them; the builds it runs always listed): each one's SHA, build time, subject and short description, and whether an update is available on its release track.",
    run: deployment,
  },
  // The bench on this stack (_plans/post-deploy-bench.md 3.3).
  bench_start: { description: BENCH_TOOL_DESCRIPTIONS.bench_start, run: benchStart },
  bench_status: { description: BENCH_TOOL_DESCRIPTIONS.bench_status, run: benchStatus },
  bench_report: { description: BENCH_TOOL_DESCRIPTIONS.bench_report, run: benchReport },
  bench_compare: { description: BENCH_TOOL_DESCRIPTIONS.bench_compare, run: benchCompare },
  bench_cancel: { description: BENCH_TOOL_DESCRIPTIONS.bench_cancel, run: benchCancel },
  work_item_propose: { description: PROPOSE_DESCRIPTION, run: workItemPropose },
  work_item_proposals: { description: PROPOSALS_DESCRIPTION, run: workItemProposals },
};

// Each tool's row in the toolset catalog (_plans/mvp-rework/11-rogo-toolsets.md, R3): the
// Rogo-wide reads any caller may make (12 says who); `assignments_effective` reads the System's
// proposals customer and the proposal tools are the System's own. Exhaustive.
const READ: ToolMeta = { effect: 'read', card: false, callers: 'any' };
const BENCH_READ: ToolMeta = { effect: 'read', card: false, callers: 'any', editorOnly: true };
const BENCH_ACT: ToolMeta = { effect: 'act', card: false, callers: 'any', editorOnly: true };
const OPERATOR_READ: ToolMeta = { effect: 'read', card: false, callers: 'any', editorOnly: true };
const OPERATOR_ACT: ToolMeta = { effect: 'act', card: false, callers: 'any', editorOnly: true };

export const OPS_TOOL_META: Record<OwnToolName, ToolMeta> = {
  providers_list: READ,
  provider_models: READ,
  provider_history: READ,
  agent_settings: OPERATOR_READ,
  agent_update: OPERATOR_ACT,
  assignments_list: OPERATOR_READ,
  assignment_set: OPERATOR_ACT,
  assignment_remove: OPERATOR_ACT,
  agents_list: READ,
  assignments_global: READ,
  subscriptions_list: READ,
  run_costs: READ,
  retro_findings: READ,
  // It starts a model run and files nothing: an act with no card, so a run conversation never
  // mounts it; a full-access Ask and an editor do (top-improvements-tool 7.3).
  improvements_suggest: { effect: 'act', card: false, callers: 'any' },
  improvements_read: READ,
  improvements_history: READ,
  system_status: READ,
  deployed: READ,
  deployment: READ,
  settings_read: READ,
  repo_git_read: { effect: 'read', card: false, callers: 'any', editorOnly: true },
  // A change to a repository's settings: an editor's act, asked before it runs; no card.
  repo_git_set: { effect: 'act', card: false, callers: 'any', editorOnly: true },
  assignments_effective: READ,
  // The bench (post-deploy-bench 3.3): an editor's and an operations System's, never mounted in a
  // conversation — its start and cancel are card-less acts, run after the editor asks.
  bench_start: BENCH_ACT,
  bench_status: BENCH_READ,
  bench_report: BENCH_READ,
  bench_compare: BENCH_READ,
  bench_cancel: BENCH_ACT,
  work_item_propose: { effect: 'act', card: false, callers: 'systems' },
  work_item_proposals: { effect: 'read', card: false, callers: 'systems' },
};

function editorTool([key, tool]: [string, EditorTool<EditorToolName>]): OpsTool {
  const name = key as EditorToolName;
  const run: ReadRunner = async (caller, args, viewer) => {
    if (caller.kind === 'system')
      throw new HttpError(403, 'FORBIDDEN', `${name} is for a person in their editor.`);
    return tool.run(caller, args, viewer);
  };
  const meta = tool.effect === 'read' ? OPERATOR_READ : OPERATOR_ACT;
  const schema = rowOf(EDITOR_TOOL_INPUTS, name, 'input schema');
  return { ...catalogTool(name, meta, { description: tool.description, run }, schema), name };
}

// Every tool, its arguments parsed by its schema before it runs.
export function opsTools(): OpsTool[] {
  return [
    ...Object.entries(TOOLS).map(([key, tool]) => {
      const name = key as OwnToolName;
      const meta = rowOf(OPS_TOOL_META, name, 'meta row');
      const schema = rowOf(OPS_TOOL_INPUTS, name, 'input schema');
      return { ...catalogTool(name, meta, tool, schema), name };
    }),
    ...(Object.entries(editorTools()) as [string, EditorTool<EditorToolName>][]).map((entry) =>
      editorTool(entry),
    ),
  ];
}

// The `rogo-ops` toolset for the catalog, with the error mapping its MCP route serves with.
export function opsToolset(errorOf: Toolset['errorOf']): Toolset {
  return { id: 'rogo-ops', tools: opsTools(), errorOf };
}
