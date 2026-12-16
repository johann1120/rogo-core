// What an agent resolves to: what its harness is given (llm-provider-design
// D16). Shared by the seeded agents' resolution spec
// (`test/unit/agent-execution/agent-resolution-snapshot.spec.ts`, the seeded agents under a
// fixed env, asserted as properties) and the database check
// (`test/live/agent-resolution-db.check.spec.ts`, every row of a real database
// under the container's env).
//
// Only the harness contract is kept — the computed name; the port parameters a
// headless agent hands its runner; for dsh the route its `run.yml` points at,
// the credential its child is handed and the effort it is told; for Codex the
// session options it is set to and the credentials its child is handed (none);
// for Claude Code the options the SDK is started with. The prompt, paths and
// tool surface are left out, so an edit that changes none of that does not
// move it.
//
// The caller registers the session tracker and heartbeat fakes, and for Claude
// Code makes `process.env` the env it means: the runner builds its child's
// environment from the process env, not a parameter.

import { createHash } from 'node:crypto';

import { parse } from 'yaml';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import type { RunParams } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { launchRunFor } from '../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import { ClaudeAgentSdkRunner } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeAgentSdkRunner.js';
import type {
  SdkMessage,
  SdkModule,
} from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/sdk.js';
import { createCodexLaunchProfile } from '../../src/agent-execution/infrastructure/agents/harnesses/codex/launch-profile.js';
import { createDshLaunchProfile } from '../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { ClaudeCodeHeadlessAgent } from '../../src/agent-execution/infrastructure/agents/model-agent.js';
import type { IPromptResolver } from '../../src/change-requests/core/ports/PromptResolver.port.js';
import { getLogger } from '../../src/logger.js';
import {
  type ModelRoute,
  ProviderRouteError,
} from '../../src/models/core/domain/providers/route.js';
import type { IProviderRegistry } from '../../src/models/core/ports/ProviderRegistry.port.js';
import { FakeClaudeCodeRunner } from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';

export const CREDENTIAL =
  /^(ROGO_PROVIDER_[A-Z0-9_]+_KEY|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN)$/;

// The `run.yml` rows that say where a dsh run goes and on which model.
const ROUTE_ROWS = new Set(['llm-pi-ai', 'acp', 'agent-default-model']);

const prompts = {
  resolveWithMeta: () =>
    Promise.resolve({
      text: 'resolve',
      promptHash: 'sha256:000000000000',
      templateSha: '0000000000000000000000000000000000000000',
      source: 'global',
    }),
} as unknown as IPromptResolver;

// Where a dsh run's route comes from (the registry, as `AcpHeadlessRunner`
// asks it), and how credential values are shown: as they are (the resolution spec's
// fixture values), or as a short hash, so a file written from a real env holds
// no secret and two runs still compare.
export interface ResolutionInputs {
  readonly env: NodeJS.ProcessEnv;
  readonly routes: Pick<IProviderRegistry, 'route'>;
  readonly redactCredentials: boolean;
}

// A prose run with no step parameters: the agent's own settings, unraised.
function proseContext(config: AgentConfig): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'prose_snapshot_fixture',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Snapshot',
    changeRequestSlug: 'snapshot',
    changeRequestBranch: 'feature/cr-1-snapshot',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-snapshot',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-phase-0--prose_snapshot_fixture/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: config,
  };
}

// What `ClaudeCodeHeadlessAgent` hands its runner for this agent.
async function runParamsFor(config: AgentConfig): Promise<RunParams> {
  const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Snapshot\n' }));
  await new ClaudeCodeHeadlessAgent(config, prompts, runner).execute(proseContext(config));
  const params = runner.calls[0];
  if (params === undefined) throw new Error(`agent ${config.id} never reached its runner`);
  return params;
}

function portParams(params: RunParams) {
  return {
    model: params.model,
    maxTurns: params.maxTurns ?? null,
    effort: params.effort ?? null,
    maxBudgetUsd: params.maxBudgetUsd ?? null,
    taskBudgetTokens: params.taskBudgetTokens ?? null,
    permissionMode: params.permissionMode ?? null,
    authMode: params.authMode,
    contextWindow: params.contextWindow ?? null,
    settingSources: params.settingSources ?? null,
  };
}

function credentialsIn(
  env: Record<string, string | undefined>,
  redact: boolean,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env)
      .filter(
        (entry): entry is [string, string] => CREDENTIAL.test(entry[0]) && entry[1] !== undefined,
      )
      .map(([name, value]) => [
        name,
        redact ? `sha256:${createHash('sha256').update(value).digest('hex').slice(0, 12)}` : value,
      ]),
  );
}

// The dsh launch profile, as `AcpHeadlessRunner` drives it: the route from the
// registry, then the profile. A model the registry refuses to route is
// recorded as the refusal, so a row that later gains a provider shows as a
// change rather than slipping in.
async function dshContract(params: RunParams, inputs: ResolutionInputs) {
  let route: ModelRoute;
  try {
    route = await inputs.routes.route(params.model);
  } catch (error) {
    if (error instanceof ProviderRouteError) return { refused: error.message };
    throw error;
  }
  const profile = createDshLaunchProfile({ dataDir: '/data' });
  const run = {
    ...launchRunFor({ ...params, permissionMode: params.permissionMode ?? 'default' }, route),
    tmpDir: '/data/run-tmp',
  };
  const patch = profile.files(run)[0]?.content ?? '';
  const rows = parse(patch) as { id: string }[];
  return {
    provider: route.providerId,
    runYml: rows.filter((row) => ROUTE_ROWS.has(row.id)),
    childCredentials: credentialsIn(profile.env(run, inputs.env), inputs.redactCredentials),
    configOptions: profile.configOptions(run),
  };
}

const INIT: SdkMessage = { type: 'system', subtype: 'init', session_id: 'sdk-1', model: 'm' };
const RESULT: SdkMessage = { type: 'result', subtype: 'success', result: 'done', num_turns: 1 };

function streamOf(messages: readonly SdkMessage[]): AsyncIterator<SdkMessage> {
  const each = messages[Symbol.iterator]();
  return { next: () => Promise.resolve(each.next()) };
}

// The Codex launch profile, as `AcpHeadlessRunner` drives it: no route (Codex
// reaches OpenAI itself on the plan), the session options it is set to, and
// what of the box's credentials its child is handed — none (D12).
function codexContract(params: RunParams, inputs: ResolutionInputs) {
  const profile = createCodexLaunchProfile({ dataDir: '/data', codexPath: () => '/codex' });
  const run = {
    ...launchRunFor({ ...params, permissionMode: params.permissionMode ?? 'default' }, null),
    tmpDir: '/data/run-tmp',
  };
  return {
    configOptions: profile.configOptions(run),
    childCredentials: credentialsIn(profile.env(run, inputs.env), inputs.redactCredentials),
  };
}

// The options `ClaudeAgentSdkRunner` starts the SDK with.
async function claudeContract(params: RunParams, inputs: ResolutionInputs) {
  let options: Record<string, unknown> | undefined;
  const sdk: SdkModule = {
    query: (args) => {
      options = args.options;
      return {
        [Symbol.asyncIterator]: () => streamOf([INIT, RESULT]),
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
    },
    createSdkMcpServer: () => ({}),
    tool: () => ({}),
  };
  await new ClaudeAgentSdkRunner(getLogger(), () => Promise.resolve(sdk)).run(params);
  if (options === undefined) throw new Error('the runner never called query()');
  const env = options['env'] as Record<string, string | undefined>;
  const systemPrompt = options['systemPrompt'] as { type: string; preset: string };
  return {
    model: options['model'],
    maxTurns: options['maxTurns'] ?? null,
    effort: options['effort'] ?? null,
    maxBudgetUsd: options['maxBudgetUsd'] ?? null,
    taskBudget: options['taskBudget'] ?? null,
    permissionMode: options['permissionMode'],
    settingSources: options['settingSources'],
    systemPrompt: { type: systemPrompt.type, preset: systemPrompt.preset },
    childCredentials: credentialsIn(env, inputs.redactCredentials),
  };
}

export async function resolveAgent(config: AgentConfig, inputs: ResolutionInputs) {
  const base = { name: config.name, type: config.type };
  if (config.mode !== 'headless') {
    return {
      ...base,
      config: {
        mode: config.mode,
        harness: config.harness,
        model: config.model,
        effort: config.effort,
        maxTurns: config.maxTurns,
        maxBudgetUsd: config.maxBudgetUsd,
        taskBudgetTokens: config.taskBudgetTokens,
        permissionMode: config.permissionMode,
        authMode: config.authMode,
        contextWindow: config.contextWindow,
      },
    };
  }
  const params = await runParamsFor(config);
  return {
    ...base,
    harness: config.harness,
    runParams: portParams(params),
    ...(await harnessContract(config, params, inputs)),
  };
}

// What the agent's harness is given, keyed by the harness.
async function harnessContract(config: AgentConfig, params: RunParams, inputs: ResolutionInputs) {
  if (config.harness === 'dsh') return { dsh: await dshContract(params, inputs) };
  if (config.harness === 'codex') return { codex: codexContract(params, inputs) };
  return { claudeCode: await claudeContract(params, inputs) };
}
