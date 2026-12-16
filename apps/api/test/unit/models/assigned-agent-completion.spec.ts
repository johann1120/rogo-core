import { resolveEvidenceBudget } from '../../../src/agent-execution/core/domain/execution-budget.js';
// Ask on the agent its `ask` assignment names (_plans/dispatcher-keeps-work-moving.md 1.2): no model
// in code. `agent/ask` runs that agent headless with no tools, on its own harness and model; with no
// model agent assigned the route is not there; every other route goes to the providers.

import { describe, expect, it, vi } from 'vitest';

import type { ExecutionBudgetEnforcement } from '../../../src/agent-execution/core/domain/execution-budget.js';
import type {
  IHeadlessAgentRunner,
  RunParams,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { FakeModelCompletion } from '../../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import type { IModelCompletion } from '../../../src/models/core/ask/ports/ModelCompletion.port.js';
import {
  AssignedAgentCompletion,
  type AssignedAgentCompletionDeps,
  promptOf,
} from '../../../src/models/infrastructure/agents/subscriptions/AssignedAgentCompletion.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';

function agent(over: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-sol',
    name: 'Sol',
    description: null,
    type: 'model',
    family: 'openai',
    harness: 'codex',
    model: 'gpt-6.1-sol',
    subscriptionFallbacks: [],
    mode: 'headless',
    effort: 'medium',
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...over,
  };
}

const providers: IModelCompletion = {
  prepare: () => Promise.resolve(null),
  hostsTools: () => false,
  hasRoute: (route) => Promise.resolve(route === 'local'),
  routeIsBilled: () => Promise.resolve(true),
  complete: () =>
    Promise.resolve({
      content: 'from a provider',
      responseId: 'r1',
      answeredModel: 'm',
      inputTokens: 1,
      cachedInputTokens: 0,
      outputTokens: 1,
    }),
};

function completion(assigned: Agent | null, answer = '{"items":[]}') {
  const calls: { harness: string; params: RunParams }[] = [];
  const routed = new AssignedAgentCompletion({
    providers,
    agent: () => Promise.resolve(assigned),
    runner: (harness): IHeadlessAgentRunner => ({
      run: (params) => {
        calls.push({ harness, params });
        return Promise.resolve({ ...noRun(), finalText: answer });
      },
    }),
  });
  return { routed, calls };
}

const MESSAGES = [
  { role: 'system' as const, content: 'Answer with JSON.' },
  { role: 'user' as const, content: 'Is this in the list?' },
];

describe('AssignedAgentCompletion', () => {
  it('runs the assigned agent on its own harness and model, headless with no tools', async () => {
    const { routed, calls } = completion(agent());
    expect(await routed.hasRoute('agent')).toBe(true);
    expect(await routed.routeIsBilled('agent')).toBe(false);
    const reply = await routed.complete({ route: 'agent', model: 'ask', messages: MESSAGES });
    expect(reply).toMatchObject({ content: '{"items":[]}', answeredModel: 'codex/gpt-6.1-sol' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      harness: 'codex',
      params: {
        prompt: promptOf(MESSAGES),
        model: 'gpt-6.1-sol',
        authMode: 'subscription',
        tools: [],
        settingSources: [],
      },
    });
    expect(calls[0]?.params).not.toHaveProperty('sessionTools');
    // Agent rows carry no fixed cap; the runner keeps its harness setting.
    expect(calls[0]?.params).not.toHaveProperty('maxTurns');
    expect(calls[0]?.params.prompt).toBe(
      '[system]\nAnswer with JSON.\n\n[user]\nIs this in the list?',
    );
  });

  it('passes only the evidence tools and a lower request cap, with a soft-cap answer nudge', async () => {
    const { routed, calls } = completion(agent());
    const sessionTools = { serverName: 'rogo_ask_evidence', tools: [] };
    expect(routed.hostsTools('agent')).toBe(true);
    expect(routed.hostsTools('local')).toBe(false);
    await routed.complete({
      route: 'agent',
      model: 'ask',
      messages: MESSAGES,
      sessionTools,
      maxTurns: 96,
    });
    const params = calls[0]?.params;
    expect(params).toMatchObject({ tools: [], settingSources: [], maxTurns: 96, softMaxTurns: 88 });
    expect(params?.sessionTools).toBe(sessionTools);
    expect(await params?.onTurnEnd?.({ trigger: 'turn_budget' } as never)).toContain(
      'answer with the requested JSON now',
    );
  });

  it('has no route when no model agent is assigned (none, or the Null agent)', async () => {
    expect(await completion(null).routed.hasRoute('agent')).toBe(false);
    expect(await completion(agent({ type: 'null' })).routed.hasRoute('agent')).toBe(false);
    await expect(
      completion(null).routed.complete({ route: 'agent', model: 'ask', messages: MESSAGES }),
    ).rejects.toThrow(/no model agent is assigned/);
  });

  it.each([
    null,
    agent({ type: 'human' }),
    agent({ type: 'system' }),
    agent({ type: 'null' }),
    agent({ mode: 'auto_session' }),
    agent({ mode: 'user_session' }),
    agent({ model: null }),
  ])('does not prepare an unsupported assignment: %j', async (assigned) => {
    const { routed, calls } = completion(assigned);
    expect(await routed.prepare({ route: 'agent', model: 'ask' })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('prepares without running and pins supported restrictions, context and the cap unit', async () => {
    const { routed, calls } = completion(agent({ contextWindow: 262_144 }));
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    expect(prepared?.capabilities).toEqual({
      selection: 'assigned',
      wire: null,
      evidenceTools: true,
      restrictedTools: true,
      disabledProjectSettings: true,
      dataOnlyTools: true,
      readOnly: 'checked',
      harness: 'codex',
      turnCapUnit: 'tool_calls',
      contextWindow: 262_144,
    });
    expect(calls).toEqual([]);
    await prepared?.complete({ messages: MESSAGES });
    expect(calls[0]?.params).toMatchObject({ tools: [], settingSources: [] });
    expect(calls[0]?.params).not.toHaveProperty('maxTurns');
    expect(calls[0]?.params).not.toHaveProperty('sessionTools');
  });

  it('does not alias a mutable assignment row between the answer and repair', async () => {
    const assigned = agent({ contextWindow: 262_144 });
    const { routed, calls } = completion(assigned);
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    if (prepared === null) throw new Error('Missing assigned execution');
    Object.assign(assigned, {
      harness: 'claude_code',
      model: 'replacement',
      effort: 'low',
      contextWindow: 131_072,
    });
    await prepared.complete({ messages: MESSAGES });
    await prepared.complete({
      messages: [...MESSAGES, { role: 'user', content: 'Fix the shape.' }],
    });
    expect(
      calls.map((call) => ({
        harness: call.harness,
        model: call.params.model,
        effort: call.params.effort,
      })),
    ).toEqual([
      { harness: 'codex', model: 'gpt-6.1-sol', effort: 'medium' },
      { harness: 'codex', model: 'gpt-6.1-sol', effort: 'medium' },
    ]);
    expect(prepared.capabilities.contextWindow).toBe(262_144);
    expect((await routed.prepare({ route: 'agent', model: 'ask' }))?.capabilities).toMatchObject({
      harness: 'claude_code',
      turnCapUnit: 'model_turns',
      contextWindow: 131_072,
    });
  });

  it('keeps trusted data-only evidence and its caller cap on a prepared execution', async () => {
    const { routed, calls } = completion(agent());
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    const sessionTools = { serverName: 'evidence', tools: [], dataOnly: true as const };
    await prepared?.complete({ messages: MESSAGES, sessionTools, maxTurns: 40 });
    expect(calls[0]?.params).toMatchObject({
      tools: [],
      settingSources: [],
      maxTurns: 40,
      softMaxTurns: 32,
    });
    expect(calls[0]?.params.sessionTools).toBe(sessionTools);
  });

  it('delegates provider preparation without resolving the assignment or starting a runner', async () => {
    const prepared = await new FakeModelCompletion(new Map([['local', { billed: false }]])).prepare(
      { route: 'local', model: 'm' },
    );
    const prepare = vi.fn(() => Promise.resolve(prepared));
    const assigned = vi.fn(() => Promise.resolve(agent()));
    const runner = vi.fn();
    const routed = new AssignedAgentCompletion({
      providers: { ...providers, prepare },
      agent: assigned,
      runner,
    });
    expect(await routed.prepare({ route: 'local', model: 'm' })).toBe(prepared);
    expect(prepare).toHaveBeenCalledWith({ route: 'local', model: 'm' });
    expect(assigned).not.toHaveBeenCalled();
    expect(runner).not.toHaveBeenCalled();
  });

  it('leaves every other route to the providers', async () => {
    const { routed, calls } = completion(agent());
    expect(await routed.hasRoute('local')).toBe(true);
    const reply = await routed.complete({ route: 'local', model: 'm', messages: [] });
    expect(reply.content).toBe('from a provider');
    expect(calls).toEqual([]);
  });
});

function withCaps(assigned: Agent, caps: NonNullable<AssignedAgentCompletionDeps['caps']>) {
  const calls: RunParams[] = [];
  const routed = new AssignedAgentCompletion({
    providers,
    agent: () => Promise.resolve(assigned),
    caps,
    runner: () => ({
      run: (params) => {
        calls.push(params);
        return Promise.resolve({ ...noRun(), finalText: '{}' });
      },
    }),
  });
  return { routed, calls };
}
const EVIDENCE = { serverName: 'evidence', dataOnly: true as const, tools: [] };
const MIXED_BUDGET: ExecutionBudgetEnforcement = {
  stage: 'substantive',
  links: [
    {
      index: 0,
      unit: 'tool_calls',
      hardLimit: 40,
      substantiveLimit: 28,
      repairLimit: 4,
      softLimit: 20,
    },
    {
      index: 1,
      unit: 'model_turns',
      hardLimit: 120,
      substantiveLimit: 70,
      repairLimit: 6,
      softLimit: 50,
    },
  ],
};

describe('prepared Ask effective execution limits', () => {
  it('enforces captured dollar/task budgets on evidence runs and retains plain-call parameters', async () => {
    const { routed, calls } = withCaps(
      agent({
        harness: 'claude_code',
        family: 'anthropic',
        maxBudgetUsd: 1.5,
        taskBudgetTokens: 4321,
        contextWindow: 262_144,
      }),
      () => Promise.resolve({ maxTurns: 50, maxToolCalls: 100 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    if (prepared === null) throw new Error('Missing prepared agent');
    const resolved = resolveEvidenceBudget(
      {
        requiredReadTurns: 2,
        requiredWireBytes: 1000,
        toolDefinitionBytes: 1000,
        initialPromptBytes: 1000,
        maxOutputTokens: 600,
      },
      prepared.limits ?? [],
      {
        unit: prepared.capabilities.turnCapUnit,
        contextWindow: prepared.capabilities.contextWindow,
      },
    );
    if (!resolved.ok) throw new Error(resolved.detail);
    expect(resolved.budget.links[0]).toMatchObject({ maxBudgetUsd: 1.5, taskBudgetTokens: 4321 });
    await prepared.complete({
      messages: MESSAGES,
      maxTurns: resolved.budget.substantiveLimit,
      executionBudget: { stage: 'substantive', links: resolved.budget.links },
    });
    expect(calls[0]).toMatchObject({ maxBudgetUsd: 1.5, taskBudgetTokens: 4321 });
    await prepared.complete({ messages: MESSAGES });
    expect(calls[1]).not.toHaveProperty('maxBudgetUsd');
    expect(calls[1]).not.toHaveProperty('taskBudgetTokens');
  });

  it('pins scoped caps and their actual harness units for primary and configured fallbacks', async () => {
    const mutable = { maxTurns: 120, maxToolCalls: 40, softTurnCapShare: 0.7 };
    const caps = vi.fn(() => Promise.resolve(mutable));
    const { routed, calls } = withCaps(
      agent({
        contextWindow: 262_144,
        subscriptionFallbacks: [
          { profile: 'headless-claude-sonnet-5-5', effort: 'low' },
          { profile: 'headless-gone', effort: 'medium' },
        ],
      }),
      caps,
    );
    const scope = { repositoryId: 'repo', customerId: 'customer' };
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' }, scope);
    if (prepared === null) throw new Error('Missing prepared assignment');
    expect(caps).toHaveBeenCalledExactlyOnceWith(scope);
    expect(prepared.limits).toMatchObject([
      {
        index: 0,
        harness: 'codex',
        unit: 'tool_calls',
        maxTurns: 40,
        contextWindow: 262_144,
        source: 'harnesses.headless.maxToolCalls',
        softTurnCapShare: 0.7,
      },
      {
        index: 1,
        harness: 'claude_code',
        unit: 'model_turns',
        maxTurns: 120,
        contextWindow: null,
        source: 'harnesses.headless.maxTurns',
        softTurnCapShare: 0.7,
      },
    ]);
    expect(prepared.fallbackCapabilities).toMatchObject([
      {
        harness: 'claude_code',
        turnCapUnit: 'model_turns',
        restrictedTools: true,
        dataOnlyTools: true,
      },
    ]);
    mutable.maxTurns = 900;
    mutable.maxToolCalls = 800;
    mutable.softTurnCapShare = 0.9;
    await prepared.complete({
      messages: MESSAGES,
      sessionTools: EVIDENCE,
      executionBudget: MIXED_BUDGET,
    });
    await prepared.complete({
      messages: MESSAGES,
      sessionTools: EVIDENCE,
      executionBudget: { ...MIXED_BUDGET, stage: 'repair' },
    });
    expect(caps).toHaveBeenCalledTimes(1);
    expect(calls[0]).toMatchObject({
      maxTurns: 28,
      softMaxTurns: 20,
      contextWindow: 262_144,
      maxTurnsSetting: 'harnesses.headless.maxToolCalls',
    });
    expect(calls[0]?.subscription?.links).toMatchObject([
      {
        index: 1,
        model: 'claude-sonnet-5-5',
        effort: 'low',
        maxTurns: 70,
        softMaxTurns: 50,
        contextWindow: null,
      },
    ]);
    expect(calls[0]?.subscription?.unresolved).toMatchObject([
      { model: 'headless-gone', reason: 'unknown_profile' },
    ]);
    expect(calls[1]).toMatchObject({ maxTurns: 4, softMaxTurns: 4 });
    expect(calls[1]?.subscription?.links).toMatchObject([{ maxTurns: 6, softMaxTurns: 6 }]);
    expect((await routed.prepare({ route: 'agent', model: 'ask' }))?.limits).toMatchObject([
      { maxTurns: 800 },
      { maxTurns: 900 },
    ]);
  });

  it('never raises captured operator caps when a caller supplies larger stage limits', async () => {
    const { routed, calls } = withCaps(
      agent({ subscriptionFallbacks: [{ profile: 'headless-claude-sonnet-5-5', effort: 'high' }] }),
      () => Promise.resolve({ maxTurns: 7, maxToolCalls: 3 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    const inflated = {
      ...MIXED_BUDGET,
      links: MIXED_BUDGET.links.map((link) => ({ ...link, substantiveLimit: 900, softLimit: 800 })),
    };
    await prepared?.complete({
      messages: MESSAGES,
      sessionTools: EVIDENCE,
      maxTurns: 500,
      executionBudget: inflated,
    });
    expect(calls[0]).toMatchObject({ maxTurns: 3, softMaxTurns: 3 });
    expect(calls[0]?.subscription?.links).toMatchObject([{ maxTurns: 7, softMaxTurns: 7 }]);
  });

  it('keeps a lower caller cap on the primary without copying its unit onto fallback limits', async () => {
    const { routed, calls } = withCaps(
      agent({ subscriptionFallbacks: [{ profile: 'headless-claude-sonnet-5-5', effort: 'high' }] }),
      () => Promise.resolve({ maxTurns: 120, maxToolCalls: 40 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    await prepared?.complete({
      messages: MESSAGES,
      sessionTools: EVIDENCE,
      maxTurns: 15,
      executionBudget: MIXED_BUDGET,
    });
    expect(calls[0]).toMatchObject({ maxTurns: 15, softMaxTurns: 15 });
    expect(calls[0]?.subscription?.links).toMatchObject([{ maxTurns: 70, softMaxTurns: 50 }]);
  });

  it('refuses missing or mismatched resolved link budgets before starting a model', async () => {
    const { routed, calls } = withCaps(
      agent({ subscriptionFallbacks: [{ profile: 'headless-claude-sonnet-5-5', effort: 'high' }] }),
      () => Promise.resolve({ maxTurns: 120, maxToolCalls: 40 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    if (prepared === null) throw new Error('Missing assignment');
    await expect(
      prepared.complete({
        messages: MESSAGES,
        executionBudget: {
          ...MIXED_BUDGET,
          links: [MIXED_BUDGET.links[0]].filter(
            (link): link is NonNullable<typeof link> => link !== undefined,
          ),
        },
      }),
    ).rejects.toThrow('Missing or incompatible execution budget');
    await expect(
      prepared.complete({
        messages: MESSAGES,
        executionBudget: {
          ...MIXED_BUDGET,
          links: MIXED_BUDGET.links.map((link) => ({ ...link, unit: 'tool_calls' })),
        },
      }),
    ).rejects.toThrow('Missing or incompatible execution budget');
    expect(calls).toEqual([]);
  });

  it('does not inject new primary run limits into an ordinary plain request', async () => {
    const { routed, calls } = withCaps(agent(), () =>
      Promise.resolve({ maxTurns: 2, maxToolCalls: 1 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    await prepared?.complete({ messages: MESSAGES });
    expect(calls[0]).not.toHaveProperty('maxTurns');
    expect(calls[0]).not.toHaveProperty('softMaxTurns');
    expect(calls[0]).not.toHaveProperty('contextWindow');
  });
});

describe('prepared Ask fallback instructions and coverage lifecycle', () => {
  it('selects a fallback system message by index while preserving the task and caller messages', async () => {
    const { routed, calls } = withCaps(
      agent({ subscriptionFallbacks: [{ profile: 'headless-claude-sonnet-5-5', effort: 'high' }] }),
      () => Promise.resolve({ maxTurns: 120, maxToolCalls: 40 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    const messages = [
      { role: 'system' as const, content: 'Primary: 28 tool calls.' },
      { role: 'user' as const, content: 'The task itself quotes Primary: 28 tool calls.' },
    ];
    const original = structuredClone(messages);
    await prepared?.complete({
      messages,
      sessionTools: EVIDENCE,
      executionBudget: MIXED_BUDGET,
      executionInstructions: {
        messageIndex: 0,
        links: [
          { index: 0, content: 'Primary: 28 tool calls.' },
          { index: 1, content: 'Fallback: 70 model turns.' },
        ],
      },
    });
    expect(calls[0]?.prompt).toBe(
      '[system]\nPrimary: 28 tool calls.\n\n[user]\nThe task itself quotes Primary: 28 tool calls.',
    );
    expect(calls[0]?.subscription?.links?.[0]?.prompt).toBe(
      '[system]\nFallback: 70 model turns.\n\n[user]\nThe task itself quotes Primary: 28 tool calls.',
    );
    expect(messages).toEqual(original);
  });

  it('refuses invalid instruction selections before starting any model', async () => {
    const { routed, calls } = withCaps(
      agent({ subscriptionFallbacks: [{ profile: 'headless-claude-sonnet-5-5', effort: 'high' }] }),
      () => Promise.resolve({ maxTurns: 120, maxToolCalls: 40 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    if (prepared === null) throw new Error('Missing assignment');
    await expect(
      prepared.complete({
        messages: MESSAGES,
        executionBudget: MIXED_BUDGET,
        executionInstructions: { messageIndex: 99, links: [] },
      }),
    ).rejects.toThrow('Invalid execution instruction message index');
    await expect(
      prepared.complete({
        messages: MESSAGES,
        executionBudget: MIXED_BUDGET,
        executionInstructions: { messageIndex: 0, links: [] },
      }),
    ).rejects.toThrow('Missing execution instructions');
    expect(calls).toEqual([]);
  });

  it('resets coverage only for a failed substantive attempt, never a shape repair', async () => {
    const { routed, calls } = withCaps(
      agent({ subscriptionFallbacks: [{ profile: 'headless-claude-sonnet-5-5', effort: 'high' }] }),
      () => Promise.resolve({ maxTurns: 120, maxToolCalls: 40 }),
    );
    const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
    const restart = vi.fn();
    await prepared?.complete({
      messages: MESSAGES,
      sessionTools: EVIDENCE,
      executionBudget: MIXED_BUDGET,
      onExecutionRestart: restart,
    });
    expect(restart).not.toHaveBeenCalled();
    await calls[0]?.subscription?.onAttemptEnded?.({} as never);
    expect(restart).toHaveBeenCalledTimes(1);
    await prepared?.complete({
      messages: MESSAGES,
      sessionTools: EVIDENCE,
      executionBudget: { ...MIXED_BUDGET, stage: 'repair' },
      onExecutionRestart: restart,
    });
    expect(calls[1]?.subscription).not.toHaveProperty('onAttemptEnded');
    expect(restart).toHaveBeenCalledTimes(1);
  });
});

it('records the subscription link that actually answered a prepared Ask', async () => {
  const routed = new AssignedAgentCompletion({
    providers,
    agent: () => Promise.resolve(agent()),
    runner: () => ({
      run: () =>
        Promise.resolve({
          ...noRun(),
          finalText: '{}',
          subscription: {
            link: 1,
            harness: 'claude_code',
            model: 'claude-sonnet-5-5',
            family: 'anthropic',
            skipped: [],
          },
        }),
    }),
  });
  const prepared = await routed.prepare({ route: 'agent', model: 'ask' });
  expect(await prepared?.complete({ messages: MESSAGES })).toMatchObject({
    answeredModel: 'claude_code/claude-sonnet-5-5',
  });
});
