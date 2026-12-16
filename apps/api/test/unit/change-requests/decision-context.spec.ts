// The run's decision context (_plans/jev/jev-pilots-implementation.md 6.1, 6.6): filled by the
// model agent from what the activity carries (no read), and carried by every runner decorator as
// it carries the rest of the params — the subscription gate to each link it runs (in place, failed
// over, in a look-only copy), the recording runner to the runner it records — while the cassette
// key ignores it, so a cassette recorded before still replays.

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  HeadlessRunError,
  type IHeadlessAgentRunner,
  type RunDecisionContext,
  type RunParams,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { registerSessionTracker } from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { RecordedClaudeCodeRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/RecordedClaudeCodeRunner.js';
import { RecordingClaudeCodeRunner } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/RecordingClaudeCodeRunner.js';
import { cassetteKey } from '../../../src/agent-execution/infrastructure/agents/harnesses/record-replay/runCassette.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { registerActivityHeartbeat } from '../../../src/change-requests/core/ports/ActivityHeartbeat.port.js';
import type { IPromptResolver } from '../../../src/change-requests/core/ports/PromptResolver.port.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/read-only-tools.js';
import { DEVELOPER_TOOLS } from '../../../src/change-requests/core/structured-contract/write-tools.js';
import type { LookOnlyCopyAccess } from '../../../src/models/core/domain/subscriptions/look-only-copy.js';
import {
  registerSubscriptionLogin,
  resetSubscriptionLogins,
} from '../../../src/models/core/ports/SubscriptionLogin.port.js';
import { resetSubscriptionMetrics } from '../../../src/models/core/ports/SubscriptionMetrics.port.js';
import { SubscriptionGate } from '../../../src/models/infrastructure/agents/subscriptions/SubscriptionGate.js';
import { FakeActivityHeartbeat } from '../../../src/shared/core/ports/__fakes__/FakeActivityHeartbeat.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { FakeSubscriptionStore } from '../../../src/shared/core/ports/__fakes__/FakeSubscriptionStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { RUN_CONTEXT } from '../../_helpers/decide-fakes.js';

const noop = (): void => {
  // Nothing beats here.
};

const config = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: 'a',
  name: 'a',
  type: 'model',
});

const prompts = {
  resolveWithMeta: () =>
    Promise.resolve({
      text: 'plan the phase',
      promptHash: 'sha256:000000000000',
      templateSha: '0000000000000000000000000000000000000000',
      source: 'global',
    }),
} as unknown as IPromptResolver;

function agentContext(phase: AgentContext['phase']): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'prose_planner_fixture',
    activityRecordId: 'rec-9',
    changeRequestId: 'cr-9',
    changeRequestNumber: 9,
    changeRequestTitle: 'Bound the retry',
    changeRequestSlug: 'bound-the-retry',
    changeRequestBranch: 'feature/cr-9-bound-the-retry',
    repositoryId: 'repo-9',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-9-bound-the-retry',
    activityRole: 'planner',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'default-phase-0--prose_planner_fixture/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase,
    areas: null,
    agentConfig: config,
  };
}

describe('the model agent fills it', () => {
  beforeEach(() => {
    registerSessionTracker(new FakeSessionTracker(createInMemoryStore()));
    registerActivityHeartbeat(new FakeActivityHeartbeat());
  });

  it('from the activity, with the phase goal inside a phase and none outside', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Plan\n' }));
    const agent = new ClaudeCodeHeadlessAgent(config, prompts, runner);
    await agent.execute(
      agentContext({
        phaseId: 'phase-row-2',
        phaseNumber: 2,
        totalPhases: 3,
        description: 'Bound the retry at three attempts.',
        files: [],
        steps: [],
      }),
    );
    await agent.execute(agentContext(null));
    expect(runner.calls.map((p) => p.decisionContext)).toEqual([
      {
        runKey: 'rec-9',
        activityRecordId: 'rec-9',
        activityType: 'prose_planner_fixture',
        phaseGoal: 'Bound the retry at three attempts.',
        changeRequestId: 'cr-9',
        repositoryId: 'repo-9',
        customerId: null,
        clientId: null,
      },
      expect.objectContaining({ runKey: 'rec-9', phaseGoal: null }),
    ]);
  });
});

function result(model: string): RunResult {
  return {
    finalText: 'done',
    sessionId: `s-${model}`,
    model,
    usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
    totalCostUsd: 0,
    numTurns: 1,
    durationMs: 1,
    stopReason: 'end_turn',
    transcript: [],
    turns: [],
  };
}

const params = (over: Partial<RunParams> = {}): RunParams => ({
  prompt: 'review the design',
  cwd: '/wt',
  model: 'claude-sonnet-5-5',
  maxTurns: 100,
  authMode: 'subscription',
  permissionMode: 'bypassPermissions',
  tools: ['Read', 'Grep'],
  disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
  correlationId: 'corr-1',
  decisionContext: RUN_CONTEXT,
  ...over,
});

describe('every runner decorator carries it', () => {
  beforeEach(() => {
    for (const harness of ['claude_code', 'codex'] as const) {
      registerSubscriptionLogin(harness, { hasLogin: () => Promise.resolve(true) });
    }
  });
  afterEach(() => {
    resetSubscriptionLogins();
    resetSubscriptionMetrics();
  });

  it('the subscription gate, to the main, to a link it fails over to, to one in a look-only copy', async () => {
    const seen: { harness: string; context: RunDecisionContext | undefined; cwd: string }[] = [];
    // A gate on a fresh store whose main fails (exhausted) or answers.
    const gateWith = async (mainFails: boolean): Promise<SubscriptionGate> => {
      const store = new FakeSubscriptionStore();
      await store.ensure(['claude_code', 'codex']);
      const runnerOf = (harness: 'claude_code' | 'codex'): IHeadlessAgentRunner => ({
        run: (p) => {
          seen.push({ harness, context: p.decisionContext, cwd: p.cwd });
          if (harness === 'claude_code' && mainFails) {
            return Promise.reject(
              new HeadlessRunError(new Error("You've hit your usage limit"), result(p.model), {
                errorClass: 'exhausted',
                resetsAt: new Date(Date.now() + 3_600_000),
              }),
            );
          }
          return Promise.resolve(result(p.model));
        },
      });
      const runners = new Map([
        ['claude_code', runnerOf('claude_code')],
        ['codex', runnerOf('codex')],
      ] as const);
      return new SubscriptionGate({
        harness: 'claude_code',
        runner: runnerOf('claude_code'),
        runners: () => runners,
        store: () => store,
        logger: pino({ level: 'silent' }),
        beat: noop,
        now: () => new Date(),
        slotWaitMs: 0,
      });
    };
    const codexLink = {
      index: 1,
      harness: 'codex' as const,
      profile: 'headless-codex-gpt-6-1-sol',
      model: 'gpt-6.1-sol',
      effort: 'high' as const,
      maxTurns: 300,
      family: 'openai',
    };
    const copy: LookOnlyCopyAccess = {
      open: () =>
        Promise.resolve({
          path: '/wt.look-only/copy-1',
          start: { head: 'h', tree: 't', index: 'i' },
          refs: 'r',
        }),
      changes: () => Promise.resolve({ paths: [], indexMoved: false, headMoved: false }),
      remove: () => Promise.resolve(),
    };
    // A writing run fails over in place; a look-only one, to a copy; a main that answers.
    await (await gateWith(true)).run(
      params({
        tools: DEVELOPER_TOOLS,
        disallowedTools: [],
        subscription: { holder: 'rec-1', links: [codexLink] },
      }),
    );
    await (await gateWith(true)).run(
      params({ subscription: { holder: 'rec-2', links: [codexLink], lookOnlyCopy: copy } }),
    );
    await (await gateWith(false)).run(params({ subscription: { holder: 'rec-3' } }));
    expect(seen.map((s) => [s.harness, s.cwd, s.context])).toEqual([
      ['claude_code', '/wt', RUN_CONTEXT],
      ['codex', '/wt', RUN_CONTEXT],
      ['claude_code', '/wt', RUN_CONTEXT],
      ['codex', '/wt.look-only/copy-1', RUN_CONTEXT],
      ['claude_code', '/wt', RUN_CONTEXT],
    ]);
  });

  it('the recording runner, to the runner it records; the cassette key ignores it', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'decision-context-cassettes-'));
    try {
      const handed: RunParams[] = [];
      const inner: IHeadlessAgentRunner = {
        run: (p) => {
          handed.push(p);
          return Promise.resolve(result(p.model));
        },
      };
      const recording = new RecordingClaudeCodeRunner(
        inner,
        dir,
        pino({ level: 'silent' }),
        () => '2026-10-09T00:00:00.000Z',
      );
      await recording.run(params());
      expect(handed[0]?.decisionContext).toEqual(RUN_CONTEXT);

      const without = params();
      delete without.decisionContext;
      expect(cassetteKey(params())).toBe(cassetteKey(without));
      expect(
        cassetteKey(params({ decisionContext: { ...RUN_CONTEXT, runKey: 'another-record' } })),
      ).toBe(cassetteKey(without));
      // Recorded with a context, replayed without one, and the other way round.
      const replay = new RecordedClaudeCodeRunner(dir);
      expect((await replay.run(without)).finalText).toBe('done');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
