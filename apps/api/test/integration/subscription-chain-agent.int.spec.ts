// The agent's side of a subscription chain (_plans/subscription-fallback/design.md, D4, D6, D9):
// its fallbacks reach the gate resolved — each link's own profile model and caps, its effort raised
// for an L3 run and capped at what its harness takes — a failed-over attempt is filed as its own
// session row, and the link that ran is written onto the activity record's execution.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
  RunResult,
} from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ClaudeCodeHeadlessAgent } from '../../src/agent-execution/infrastructure/agents/model-agent.js';
import { ASSURANCE_LEVEL_KEY } from '../../src/change-requests/core/domain/assurance-level.js';
import type { IPromptResolver } from '../../src/change-requests/core/ports/PromptResolver.port.js';
import { resolveLinks } from '../../src/models/infrastructure/agents/subscriptions/links.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const prompts = {
  resolveWithMeta: () =>
    Promise.resolve({
      text: 'You plan.',
      promptHash: 'sha256:0',
      templateSha: '0',
      source: 'global',
    }),
} as unknown as IPromptResolver;

const AGENT_ID = '00000000-0000-4000-8000-000000000046';

const CONFIG: AgentConfig = {
  id: AGENT_ID,
  name: 'claude-headless-sonnet-5-5-high+codex-gpt-6-1-sol-high+grok-grok-4-6-xhigh',
  type: 'model',
  mode: 'headless',
  harness: 'claude_code',
  model: 'claude-sonnet-5-5',
  modelEntryId: null,
  fallbackEntryIds: [],
  subscriptionFallbacks: [
    { profile: 'headless-codex-gpt-6-1-sol', effort: 'high' },
    { profile: 'headless-grok-4-6', effort: 'high' },
    { profile: 'headless-gone', effort: 'high' },
  ],
  effort: 'high',
  // As `mapAgentToConfig` builds it from the row, which carries no turn cap (3.2).
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: 'bypassPermissions',
  authMode: 'subscription',
  contextWindow: null,
  parameters: {},
};

function contextOf(stepParameters: Record<string, unknown>): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'prose_snapshot_fixture',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Chain',
    changeRequestSlug: 'chain',
    changeRequestBranch: 'feature/cr-1-chain',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-chain',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-phase-0--prose_snapshot_fixture/cycle-1',
    priorOutputs: {},
    stepParameters,
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    excludeFamilies: ['anthropic'],
    agentConfig: CONFIG,
  };
}

describe('resolving a chain for a run', () => {
  // The link's cap is the setting in its own harness's unit — tool calls over ACP — at the
  // default here (_plans/agent-run-caps-as-settings.md 2.2).
  it('each link runs its own profile; an L3 run raises its effort, capped at its harness', () => {
    const plain = resolveLinks(CONFIG.subscriptionFallbacks ?? [], {});
    expect(plain.links).toEqual([
      {
        index: 1,
        harness: 'codex',
        profile: 'headless-codex-gpt-6-1-sol',
        model: 'gpt-6.1-sol',
        effort: 'high',
        maxTurns: 1000,
        maxTurnsSetting: 'harnesses.headless.maxToolCalls',
        family: 'openai',
      },
      {
        index: 2,
        harness: 'grok',
        profile: 'headless-grok-4-6',
        model: 'grok-4.6',
        effort: 'high',
        maxTurns: 1000,
        maxTurnsSetting: 'harnesses.headless.maxToolCalls',
        family: 'xai',
      },
    ]);
    expect(plain.unresolved).toEqual([
      {
        harness: 'unknown',
        model: 'headless-gone',
        reason: 'unknown_profile',
        detail: "no profile 'headless-gone' in the catalog",
      },
    ]);
    const l3 = resolveLinks([{ profile: 'headless-grok-4-6', effort: 'max' }], {
      [ASSURANCE_LEVEL_KEY]: 3,
    });
    // Raised to at least xhigh; grok takes nothing above it.
    expect(l3.links[0]?.effort).toBe('xhigh');
  });
});

describe('a chained run, from the agent', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    const now = new Date('2026-10-03T00:00:00.000Z');
    harness.store.activityRecords.set('rec-1', {
      id: 'rec-1',
      changeRequestId: 'cr-1',
      phaseId: null,
      activityType: 'prose_snapshot_fixture',
      agentId: AGENT_ID,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 3,
      inputData: {
        execution: {
          agentId: AGENT_ID,
          mode: 'headless',
          harness: 'claude_code',
          model: 'claude-sonnet-5-5',
          effort: 'high',
          family: 'anthropic',
          link: 0,
        },
      },
      outputData: null,
      errorMessage: null,
      correlationId: 'corr-1',
      deliveredSha: null,
      startedAt: now,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('hands the gate its links and exclusions, files a failed-over attempt, and records the link that ran', async () => {
    let seen: RunParams | undefined;
    const runner: IHeadlessAgentRunner = {
      async run(params): Promise<RunResult> {
        seen = params;
        await params.subscription?.onAttemptEnded?.({
          link: 0,
          harness: 'claude_code',
          model: 'claude-sonnet-5-5',
          error: new Error("You've hit your limit"),
          errorClass: 'exhausted',
          partial: null,
          durationMs: 1200,
        });
        return {
          finalText: '# Phase plan\n',
          sessionId: 's-codex',
          model: 'gpt-6.1-sol',
          usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
          totalCostUsd: null,
          numTurns: 1,
          durationMs: 5,
          stopReason: 'end_turn',
          transcript: [],
          turns: [],
          subscription: {
            link: 1,
            harness: 'codex',
            model: 'gpt-6.1-sol',
            effort: 'high',
            family: 'openai',
            skipped: [],
            failedOverFrom: {
              link: 0,
              harness: 'claude_code',
              model: 'claude-sonnet-5-5',
              errorClass: 'exhausted',
            },
          },
        };
      },
    };

    const result = await new ClaudeCodeHeadlessAgent(CONFIG, prompts, runner).execute(
      contextOf({}),
    );

    expect(result.status).toBe('success');
    expect(seen?.subscription).toMatchObject({
      holder: 'rec-1',
      excludeFamilies: ['anthropic'],
      links: [{ harness: 'codex' }, { harness: 'grok' }],
      unresolved: [{ reason: 'unknown_profile' }],
    });
    // The run's own session opened first; the failed attempt's row beside it.
    const sessions = [...harness.store.agentSessions.values()];
    expect(sessions.map((s) => [s.status, s.harness, s.model])).toEqual([
      ['success', 'codex', 'gpt-6.1-sol'],
      ['failed', 'claude_code', 'claude-sonnet-5-5'],
    ]);
    expect(sessions[1]?.metadata).toMatchObject({
      subscription: { link: 0, harness: 'claude_code', errorClass: 'exhausted', failedOver: true },
    });
    expect(sessions[0]?.metadata).toMatchObject({
      subscription: { link: 1, harness: 'codex', failedOverFrom: { errorClass: 'exhausted' } },
    });
    expect(harness.store.activityRecords.get('rec-1')?.inputData).toMatchObject({
      execution: {
        harness: 'codex',
        model: 'gpt-6.1-sol',
        effort: 'high',
        family: 'openai',
        link: 1,
      },
    });
  });
});
