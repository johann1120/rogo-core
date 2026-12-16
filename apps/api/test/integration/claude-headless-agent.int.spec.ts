import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Widen the typed ActivityOutput union to a Record for key-level asserts.
const rec = (o: unknown): Record<string, unknown> => (o ?? {}) as Record<string, unknown>;

import type { AgentConfig, AgentContext } from '../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { ClaudeCodeHeadlessAgent } from '../../src/agent-execution/infrastructure/agents/model-agent.js';
import { FakeClaudeCodeRunner } from '../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakePromptResolver } from '../../src/shared/core/ports/__fakes__/FakePromptResolver.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const config: AgentConfig = agentConfigFromProfile('headless-dsh-qwen3-8', {
  id: '00000000-0000-4000-8000-000000000011',
  name: 'claude-code-headless',
  type: 'model',
});

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'developer',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'coder',
    activityOutputShape: 'code_change',
    structuredContract: null,
    stepKey: 'step-1/cycle-1',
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
    ...over,
  };
}

describe('ClaudeCodeHeadlessAgent', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('developer: returns success and real session metrics from a fileChanges summary', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText:
        '```json\n{"fileChanges":[{"filePath":"src/a.ts","operation":"modify","isTest":false,"summary":"x"}]}\n```',
      usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
      totalCostUsd: 0.02,
    }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);

    const result = await agent.execute(ctx());

    expect(result.status).toBe('success');
    expect(result.session?.tokenUsage?.totalTokens).toBe(1200);
    expect(result.session?.estimatedCost).toBe(0.02);
    expect(harness.store.agentSessions.size).toBe(1);
  });

  // execution-profiles Phase 3 — effort is a profile field now, and it has to
  // reach the SDK through the runner port for the profile to mean anything.
  describe('effort', () => {
    // Every model profile names an effort now. What matters here is that
    // whatever the profile names reaches the wire — `config` is built from the
    // seeded producing profile, which names `high`.
    it("sends the agent's effort on an ordinary run", async () => {
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);
      await agent.execute(ctx({ activityRole: 'designer', activityOutputShape: 'document' }));
      expect(runner.calls[0]?.effort).toBe('high');
    });

    it("sends the profile's effort when it names one", async () => {
      const raised = agentConfigFromProfile('auto-session-claude-opus-xhigh', {
        id: 'a-raised',
        name: 'opus-raised',
        type: 'model',
      });
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      const agent = new ClaudeCodeHeadlessAgent(raised, new FakePromptResolver(), runner);
      await agent.execute(
        ctx({
          agentConfig: raised,
          activityRole: 'designer',
          activityOutputShape: 'document',
        }),
      );
      expect(runner.calls[0]?.effort).toBe('xhigh');
      expect(runner.calls[0]?.model).toBe('claude-opus-5');
    });

    // The gate TELLS an L3 run it is one, so the agent's standing baseline is
    // RAISED to `xhigh` for that run.
    it("raises the agent's baseline to xhigh for an L3 step", async () => {
      const lowered: AgentConfig = { ...config, effort: 'low' };
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      const agent = new ClaudeCodeHeadlessAgent(lowered, new FakePromptResolver(), runner);
      await agent.execute(
        ctx({
          agentConfig: lowered,
          activityRole: 'designer',
          activityOutputShape: 'document',
          stepParameters: { assuranceLevel: 3 },
        }),
      );
      expect(runner.calls[0]?.effort).toBe('xhigh');
    });

    // Raises, never replaces. An operator who configured this agent at `max`
    // asked for more than L3's floor, and stepping it back down to `xhigh`
    // would silently ignore the value they set on the agents page.
    it('leaves an agent configured above xhigh alone at L3', async () => {
      const maxed: AgentConfig = { ...config, effort: 'max' };
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      const agent = new ClaudeCodeHeadlessAgent(maxed, new FakePromptResolver(), runner);
      await agent.execute(
        ctx({
          agentConfig: maxed,
          activityRole: 'designer',
          activityOutputShape: 'document',
          stepParameters: { assuranceLevel: 3 },
        }),
      );
      expect(runner.calls[0]?.effort).toBe('max');
    });

    // The whole point of the column: an agent created at `high` on the agents
    // page thinks that hard on every ordinary run, with no gate involved.
    it("sends the agent's own effort on a run no gate levelled", async () => {
      const raised: AgentConfig = { ...config, effort: 'high' };
      const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design' }));
      const agent = new ClaudeCodeHeadlessAgent(raised, new FakePromptResolver(), runner);
      await agent.execute(
        ctx({
          agentConfig: raised,
          activityRole: 'designer',
          activityOutputShape: 'document',
        }),
      );
      expect(runner.calls[0]?.effort).toBe('high');
    });
  });

  it('designer: returns a design/design.md artifact for the executor to write', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: '# Design\n\nApproach.' }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);

    const result = await agent.execute(
      ctx({
        activityType: 'solution_architect',
        activityRole: 'designer',
        activityOutputShape: 'document',
      }),
    );

    expect(result.status).toBe('success');
    expect(result.artifacts[0]?.relativePath).toBe(
      '_rogo/change-requests/CR-1-title/design/design.md',
    );
  });

  it('reviewer: surfaces a rejected verdict the gate can read', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText: '```json\n{"decision":"rejected","comments":"missing error handling"}\n```',
    }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);

    const result = await agent.execute(
      ctx({
        activityType: 'code_review_l1',
        activityRole: 'reviewer',
        activityOutputShape: 'review_decision',
      }),
    );

    expect(result.status).toBe('success');
    expect(rec(result.outputData)['decision']).toBe('rejected');
    expect(rec(result.outputData)['comments']).toBe('missing error handling');
  });

  it('threads accumulated review comments into the run prompt', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText:
        '```json\n{"fileChanges":[{"filePath":"src/a.ts","operation":"modify","isTest":false,"summary":"y"}]}\n```',
    }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);

    await agent.execute(
      ctx({ reviewComments: ['[cycle 1][code_review_l1] handle the null case'] }),
    );

    expect(runner.calls[0]?.prompt).toContain('handle the null case');
    expect(runner.calls[0]?.prompt).toContain('## Review Comments');
  });

  it('maps a max_turns stop into a failed result without throwing', async () => {
    const runner = new FakeClaudeCodeRunner(() => ({
      finalText: 'partial',
      stopReason: 'max_turns',
    }));
    const agent = new ClaudeCodeHeadlessAgent(config, new FakePromptResolver(), runner);

    const result = await agent.execute(ctx());

    expect(result.status).toBe('failed');
    expect(result.errorMessage).toContain('maxTurns');
  });

  it('fails loud at construction when authMode is missing — no silent fallback', () => {
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: 'x' }));
    expect(
      () =>
        new ClaudeCodeHeadlessAgent(
          { ...config, authMode: null },
          new FakePromptResolver(),
          runner,
        ),
    ).toThrow(/authMode/);
  });
});
