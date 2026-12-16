import { describe, expect, it } from 'vitest';
import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import type { RunParams } from '../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { noRun } from '../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import type { CompletionCapabilities } from '../../src/models/core/ask/ports/CompletionResolver.port.js';
import { AssignedAgentCompletion } from '../../src/models/infrastructure/agents/subscriptions/AssignedAgentCompletion.js';
import { ProviderCompletion } from '../../src/models/infrastructure/providers/ProviderCompletion.js';
import type { Agent } from '../../src/shared/core/domain/types.js';
import { FakeProviderRegistry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { completionResolverContract } from './CompletionResolver.contract.js';

function urlOf(input: string | URL | Request): string {
  return input instanceof Request ? input.url : input.toString();
}
function bodyOf(init: RequestInit | undefined): { model?: string; temperature?: number } {
  if (typeof init?.body !== 'string') throw new Error('Expected a serialized request body');
  return JSON.parse(init.body) as { model?: string; temperature?: number };
}

completionResolverContract('ProviderCompletion', () => {
  let resolutionError: Error | null = null;
  let executionError: Error | null = null;
  const calls: { url: string; init: RequestInit }[] = [];
  class ResolvingRegistry extends FakeProviderRegistry {
    override provider(id: string) {
      return resolutionError === null ? super.provider(id) : Promise.reject(resolutionError);
    }
  }
  const registry = new ResolvingRegistry({
    providers: [{ id: 'provider', kind: 'openai_compatible', baseURL: 'https://old.test/v1' }],
    entries: [
      {
        id: 'entry',
        providerId: 'provider',
        servedName: 'original',
        label: 'original',
        family: null,
        contextWindow: 262_144,
      },
    ],
  });
  const resolver = new ProviderCompletion({
    registry,
    env: {},
    fetch: (url, init) => {
      if (init === undefined) throw new Error('Missing request');
      calls.push({ url: urlOf(url), init });
      if (executionError !== null) return Promise.reject(executionError);
      return Promise.resolve(Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }));
    },
  });
  const capabilities: CompletionCapabilities = {
    selection: 'configured',
    wire: 'chat_completions',
    evidenceTools: false,
    restrictedTools: false,
    disabledProjectSettings: false,
    dataOnlyTools: false,
    readOnly: null,
    harness: null,
    turnCapUnit: null,
    contextWindow: 262_144,
  };
  return {
    resolver,
    target: { route: 'provider', model: 'original' },
    missingTarget: { route: 'missing', model: 'original' },
    capabilities,
    calls: () => calls.length,
    identity: () => {
      const last = calls.at(-1);
      const body = bodyOf(last?.init);
      return { url: last?.url, model: body.model };
    },
    expectedIdentity: { url: 'https://old.test/v1/chat/completions', model: 'original' },
    lastSignal: () => calls.at(-1)?.init.signal ?? undefined,
    changeConfiguration: () => {
      const provider = registry.providers[0];
      const entry = registry.entries[0];
      if (provider === undefined || entry === undefined) throw new Error('Missing fixture rows');
      registry.providers = [{ ...provider, baseURL: 'https://new.test/v1' }];
      registry.entries = [{ ...entry, contextWindow: 131_072 }];
    },
    changedContextWindow: 131_072,
    failResolution: (error) => {
      resolutionError = error;
    },
    failExecution: (error) => {
      executionError = error;
    },
  };
});

function assignedAgent(): Agent {
  return {
    id: 'assigned',
    name: 'Assigned',
    description: null,
    type: 'model',
    family: 'openai',
    harness: 'codex',
    model: 'original',
    mode: 'headless',
    effort: 'medium',
    subscriptionFallbacks: [],
    maxBudgetUsd: null,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: 262_144,
    configuration: {},
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}

completionResolverContract('AssignedAgentCompletion', () => {
  let assignment: Agent | null = assignedAgent();
  let resolutionError: Error | null = null;
  let executionError: Error | null = null;
  const calls: { harness: AgentConfig['harness']; params: RunParams }[] = [];
  const resolver = new AssignedAgentCompletion({
    providers: new FakeModelCompletion(new Map()),
    agent: () =>
      resolutionError === null ? Promise.resolve(assignment) : Promise.reject(resolutionError),
    runner: (harness) => ({
      run: (params) => {
        calls.push({ harness, params });
        if (executionError !== null) return Promise.reject(executionError);
        return Promise.resolve({ ...noRun(), finalText: '{"ok":true}' });
      },
    }),
  });
  const capabilities: CompletionCapabilities = {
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
  };
  return {
    resolver,
    target: { route: 'agent', model: 'ask' },
    missingTarget: { route: 'missing', model: 'ask' },
    capabilities,
    calls: () => calls.length,
    identity: () => ({ harness: calls.at(-1)?.harness, model: calls.at(-1)?.params.model }),
    expectedIdentity: { harness: 'codex', model: 'original' },
    lastSignal: () => calls.at(-1)?.params.signal,
    changeConfiguration: () => {
      assignment = {
        ...assignedAgent(),
        harness: 'claude_code',
        model: 'replacement',
        contextWindow: 131_072,
      };
    },
    changedContextWindow: 131_072,
    failResolution: (error) => {
      resolutionError = error;
    },
    failExecution: (error) => {
      executionError = error;
    },
  };
});

describe('prepared provider configuration', () => {
  it('does not alias the registry route or its nested settings after preparation', async () => {
    const registry = new FakeProviderRegistry({
      providers: [{ id: 'provider', kind: 'openai_compatible', baseURL: 'https://old.test/v1' }],
      entries: [
        {
          id: 'entry',
          providerId: 'provider',
          servedName: 'original',
          label: 'original',
          family: null,
          contextWindow: 262_144,
          settings: { body: { temperature: 0.2 }, headers: { 'X-Choice': 'original' } },
        },
      ],
    });
    const route = await registry.route('provider/original');
    const calls: { url: string; init: RequestInit }[] = [];
    const resolver = new ProviderCompletion({
      registry: { provider: (id) => registry.provider(id), route: () => Promise.resolve(route) },
      env: {},
      fetch: (url, init) => {
        if (init === undefined) throw new Error('Missing provider request');
        calls.push({ url: urlOf(url), init });
        return Promise.resolve(
          Response.json({ choices: [{ message: { content: '{"ok":true}' } }] }),
        );
      },
    });
    const prepared = await resolver.prepare({ route: 'provider', model: 'original' });
    if (prepared === null) throw new Error('Missing provider execution');
    Object.assign(route, { baseURL: 'https://changed.test/v1', servedName: 'replacement' });
    Object.assign(route.body, { temperature: 1 });
    Object.assign(route.headers, { 'X-Choice': 'replacement' });
    await prepared.complete({ messages: [{ role: 'user', content: 'Answer.' }] });
    expect(calls[0]?.url).toBe('https://old.test/v1/chat/completions');
    expect(bodyOf(calls[0]?.init)).toMatchObject({
      model: 'original',
      temperature: 0.2,
    });
    expect(calls[0]?.init.headers).toMatchObject({ 'X-Choice': 'original' });
  });
});
