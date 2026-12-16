// A feature's run captures the registry's limits once at launch/open, with the same
// per-check allowances as a CR. A later override cannot change an already-open run.
//
// The turn cap (_plans/agent-run-caps-as-settings.md 2.3, 3.2): an agent row carries no cap, so a
// feature run reads `harnesses.headless.maxTurns` (Claude Code) or `maxToolCalls` (ACP) at the run's
// most specific scope, and is no longer refused. A fixed cap lives only on a fixed-purpose catalog
// profile, which no row carries: it is kept and names no setting.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  effectiveMaxTurns,
  maxTurnsSettingOf,
} from '../../../src/agent-execution/core/domain/run-caps.js';
import {
  type IHeadlessAgentRunner,
  type RunParams,
  registerHeadlessRunner,
  resetHeadlessRunners,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import type { ObtainInput } from '../../../src/change-requests/core/structured-contract/index.js';
import { AgentFeatureHeadlessRuns } from '../../../src/change-requests/infrastructure/agents/execution/feature-headless-runs.js';
import {
  HEADLESS_MAX_TOOL_CALLS,
  HEADLESS_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/harnesses.js';
import { defaultHeadlessRunCaps } from '../../../src/platform/core/domain/settings/headless-limits.js';
import { getSettings } from '../../../src/platform/core/ports/Settings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const HEADLESS_CLAUDE = '00000000-0000-4000-8000-000000000048';
// The Codex chain agent: headless over ACP, counting tool calls.
const HEADLESS_CODEX = '00000000-0000-4000-8000-000000000049';
const CREATED = new Date('2026-01-01T00:00:00.000Z');

// The harness's Null agent row, given a seeded headless agent's fields, so the
// feature run opens a headless agent of that harness.
function asSeeded(harness: TestHarness, seedId: string): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === seedId);
  if (seed === undefined) throw new Error(`no seeded agent ${seedId}`);
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  const fields = mapAgent({
    id: seed.id,
    description: seed.description,
    type: seed.type,
    family: seed.family,
    ...seedAgentFields(seed),
    modelEntryId: seed.modelEntryId,
    modelEntry: entry,
    configuration: seed.configuration,
    isActive: true,
    createdAt: CREATED,
    updatedAt: CREATED,
  });
  const agent = harness.store.agents.get(TEST_IDS.nullAgentId);
  if (agent === undefined) throw new Error('the harness seeds the Null agent');
  const replaced = { ...agent, ...fields, id: agent.id };
  harness.store.agents.set(agent.id, replaced);
  return replaced;
}

// What the draft holds before any accepted submit.
const NOTHING: unknown = void 0;

// What the engine hands the host: a contract with no completion checks and a
// session that never received a submit.
const obtain = {
  spec: {
    contract: {
      serverName: 'cr_intake',
      submitTool: 'submit_intake',
      completionChecks: [],
      ioCompletionChecks: [],
    },
    activityRole: 'analyst',
  },
  context: { activityType: 'cr-intake' },
  gateContext: {},
  outputSchema: '## Output schema',
  session: {
    sessionTools: { serverName: 'cr_intake', tools: [] },
    tools: [],
    allowedTools: [],
    disallowedTools: [],
    state: { submitted: () => NOTHING, rejections: () => [] },
  },
} as unknown as ObtainInput;

describe('a feature headless run (no change request) — the caps it hands the runner', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetHeadlessRunners();
  });

  it('registry defaults: 14 refused submits, independent check allowances, 2 upstream retries', async () => {
    const agent = asSeeded(harness, HEADLESS_CLAUDE);
    const seen: RunParams[] = [];
    const recording: IHeadlessAgentRunner = {
      run: (params) => {
        seen.push(params);
        return Promise.reject(new Error('stop here'));
      },
    };
    registerHeadlessRunner(agent.harness, recording);
    const run = await new AgentFeatureHeadlessRuns(pino({ level: 'silent' })).open({
      owner: featureOwner('cr-intake', '00000000-0000-4000-8000-0000000000aa', TEST_IDS.customerId),
      agentId: agent.id,
      workspace: { cwd: '/data/worktrees/cr-intake/i1', readOnlyDirs: [] },
      systemPrompt: 'system',
      prompt: 'prompt',
      correlationId: 'corr_intake',
    });

    await expect(run.host.obtainSubmission(obtain)).rejects.toThrow('stop here');

    expect(seen).toHaveLength(1);
    expect(seen[0]?.maxRejectedSubmits).toBe(14);
    expect(seen[0]?.maxFollowUps).toBe(10);
    expect(seen[0]?.maxUpstreamRetries).toBe(2);
  });
  it('captures feature settings once when opened, at customer scope', async () => {
    const agent = asSeeded(harness, HEADLESS_CLAUDE);
    const at = { level: 'customer' as const, id: TEST_IDS.customerId };
    const settings = getSettings();
    await settings.set('harnesses.headless.maxFollowUps', at, 2, 'test');
    await settings.set('harnesses.headless.maxRejectedSubmits', at, 7, 'test');
    await settings.set('harnesses.acp.maxUpstreamRetries', at, 4, 'test');
    const seen: RunParams[] = [];
    registerHeadlessRunner(agent.harness, {
      run: (params) => {
        seen.push(params);
        return Promise.reject(new Error('stop here'));
      },
    });
    const run = await new AgentFeatureHeadlessRuns(pino({ level: 'silent' })).open({
      owner: featureOwner(
        'run-analysis',
        '00000000-0000-4000-8000-0000000000aa',
        TEST_IDS.customerId,
      ),
      agentId: agent.id,
      workspace: { cwd: '/data/worktrees/analysis/i1', readOnlyDirs: [] },
      systemPrompt: 'system',
      prompt: 'prompt',
      correlationId: 'corr_analysis',
    });
    await settings.set('harnesses.headless.maxFollowUps', at, 9, 'test');
    await expect(run.host.obtainSubmission(obtain)).rejects.toThrow('stop here');
    expect(seen[0]?.maxRejectedSubmits).toBe(7);
    expect(seen[0]?.maxUpstreamRetries).toBe(4);
    expect(seen[0]?.maxFollowUps).toBe(4);
  });
});

describe('a feature headless run — the turn cap it hands the runner', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetHeadlessRunners();
  });

  const repository = { level: 'repository' as const, id: TEST_IDS.repositoryId };

  // Opens a run for `agent` on the test repository and returns what its runner was handed.
  async function runParamsOf(agent: Agent): Promise<RunParams> {
    const seen: RunParams[] = [];
    registerHeadlessRunner(agent.harness, {
      run: (params) => {
        seen.push(params);
        return Promise.reject(new Error('stop here'));
      },
    });
    const run = await new AgentFeatureHeadlessRuns(pino({ level: 'silent' })).open({
      owner: featureOwner(
        'run-analysis',
        '00000000-0000-4000-8000-0000000000aa',
        TEST_IDS.customerId,
      ),
      agentId: agent.id,
      repositoryId: TEST_IDS.repositoryId,
      workspace: { cwd: '/data/worktrees/analysis/i1', readOnlyDirs: [] },
      systemPrompt: 'system',
      prompt: 'prompt',
      correlationId: 'corr_analysis',
    });
    await expect(run.host.obtainSubmission(obtain)).rejects.toThrow('stop here');
    expect(seen).toHaveLength(1);
    const params = seen[0];
    if (params === undefined) throw new Error('the runner was never called');
    return params;
  }

  it('Claude Code with no cap of its own: a repository-scoped maxTurns reaches the runner', async () => {
    const agent = asSeeded(harness, HEADLESS_CLAUDE);
    await harness.settings.override(HEADLESS_MAX_TURNS, 7, repository);
    await harness.settings.override(HEADLESS_MAX_TOOL_CALLS, 40, repository);

    const params = await runParamsOf(agent);

    expect(params.maxTurns).toBe(7);
    expect(params.maxTurnsSetting).toBe('harnesses.headless.maxTurns');
  });

  it('an ACP harness with no cap of its own: a repository-scoped maxToolCalls reaches the runner', async () => {
    const agent = asSeeded(harness, HEADLESS_CODEX);
    expect(agent.harness).toBe('codex');
    await harness.settings.override(HEADLESS_MAX_TURNS, 7, repository);
    await harness.settings.override(HEADLESS_MAX_TOOL_CALLS, 40, repository);

    const params = await runParamsOf(agent);

    expect(params.maxTurns).toBe(40);
    expect(params.maxTurnsSetting).toBe('harnesses.headless.maxToolCalls');
  });

  it('no cap of its own and no override: not refused, it runs with 1000', async () => {
    const agent = asSeeded(harness, HEADLESS_CLAUDE);

    const params = await runParamsOf(agent);

    expect(params.maxTurns).toBe(1000);
    expect(params.maxTurnsSetting).toBe('harnesses.headless.maxTurns');
  });

  // A feature run maps its agent row (`mapAgentToConfig`), which is never fixed-purpose; the fixed
  // caps are reached only through `agentConfigFromProfile`. What the run hands the runner for such a
  // config is what these two compute from it (feature-headless-runs.ts).
  it('a fixed-purpose profile: its own cap, no setting overrides it, and none is named', () => {
    const config = agentConfigFromProfile('headless-dsh-qwen3-8-intake-draft', {
      id: 'intake-draft',
      name: 'intake-draft',
      type: 'model',
    });
    const caps = { ...defaultHeadlessRunCaps(), maxTurns: 7, maxToolCalls: 7 };

    expect(effectiveMaxTurns(config, caps)).toBe(1);
    expect(maxTurnsSettingOf(config)).toBeNull();
  });
});

// tokens-and-cost-everywhere 6.1: a feature's row is filed when its run ends; it names the
// subscription the link that ran counts against, and starts when the run started — so a run
// over midnight counts in the month it began.
describe('a feature headless run — the session row it files', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
    resetHeadlessRunners();
  });

  it('names the subscription its link ran on and the time the run started', async () => {
    const agent = asSeeded(harness, HEADLESS_CODEX);
    registerHeadlessRunner(agent.harness, {
      run: (params) =>
        Promise.resolve({
          finalText: 'done',
          sessionId: 'codex-session-1',
          model: params.model,
          usage: { inputTokens: 1000, outputTokens: 100, totalTokens: 1100 },
          totalCostUsd: 0.3,
          numTurns: 1,
          durationMs: 5,
          stopReason: 'end_turn',
          transcript: [],
          turns: [],
        }),
    });
    const before = Date.now();
    const run = await new AgentFeatureHeadlessRuns(pino({ level: 'silent' })).open({
      owner: featureOwner(
        'run-analysis',
        '00000000-0000-4000-8000-0000000000ab',
        TEST_IDS.customerId,
      ),
      agentId: agent.id,
      workspace: { cwd: '/data/worktrees/analysis/i2', readOnlyDirs: [] },
      systemPrompt: 'system',
      prompt: 'prompt',
      correlationId: 'corr_analysis',
    });
    // The runner submits nothing: the obtain fails, and the run is still filed at its finish.
    await run.host.obtainSubmission(obtain).catch(() => null);
    await run.finish({ delivered: true });
    const rows = [...harness.store.agentSessions.values()].filter(
      (r) => r.owner?.id === '00000000-0000-4000-8000-0000000000ab',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ authMode: 'subscription', subscriptionId: 'codex' });
    expect(rows[0]?.startedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(rows[0]?.startedAt.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
