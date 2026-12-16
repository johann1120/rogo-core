import { describe, expect, it } from 'vitest';
import type { ExecutionLimit } from '../../src/agent-execution/core/domain/execution-budget.js';
import { FakeModelCompletion } from '../../src/models/core/ask/ports/__fakes__/FakeModelCompletion.js';
import type { CompletionCapabilities } from '../../src/models/core/ask/ports/CompletionResolver.port.js';
import type { CompletionRequest } from '../../src/models/core/ask/ports/ModelCompletion.port.js';
import { completionResolverContract } from './CompletionResolver.contract.js';

completionResolverContract('FakeModelCompletion', () => {
  let resolutionError: Error | null = null;
  let executionError: Error | null = null;
  let signal: AbortSignal | undefined;
  const capabilities: CompletionCapabilities = {
    selection: 'assigned',
    wire: null,
    evidenceTools: true,
    restrictedTools: true,
    disabledProjectSettings: true,
    dataOnlyTools: true,
    readOnly: 'held',
    harness: null,
    turnCapUnit: 'tool_calls',
    contextWindow: 262_144,
  };
  const route = { billed: false, tools: true, capabilities };
  class ResolvingFake extends FakeModelCompletion {
    override hasRoute(id: string) {
      return resolutionError === null ? super.hasRoute(id) : Promise.reject(resolutionError);
    }
  }
  const resolver = new ResolvingFake(new Map([['fake', route]]));
  const answer = (request: CompletionRequest): Promise<string> => {
    signal = request.signal;
    return executionError === null
      ? Promise.resolve('{"ok":true}')
      : Promise.reject(executionError);
  };
  resolver.reply(...Array.from({ length: 4 }, () => answer));
  return {
    resolver,
    target: { route: 'fake', model: 'original' },
    missingTarget: { route: 'missing', model: 'original' },
    capabilities: { ...capabilities },
    calls: () => resolver.requests.length,
    identity: () => {
      const last = resolver.requests.at(-1);
      return { route: last?.route, model: last?.model };
    },
    expectedIdentity: { route: 'fake', model: 'original' },
    lastSignal: () => signal,
    changeConfiguration: () => {
      route.capabilities = { ...capabilities, contextWindow: 131_072 };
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

describe('fake completion effective limit metadata', () => {
  it('pins immutable per-route limits instead of aliasing later fixture changes', async () => {
    const limit: ExecutionLimit = {
      index: 0,
      harness: null,
      unit: 'tool_calls',
      maxTurns: 40,
      contextWindow: 262_144,
      source: 'fixture cap',
    };
    const route = {
      billed: false,
      tools: true,
      limits: [limit],
      fallbackCapabilities: [
        {
          selection: 'assigned' as const,
          wire: null,
          evidenceTools: true,
          restrictedTools: true,
          disabledProjectSettings: true,
          dataOnlyTools: true,
          readOnly: 'held' as const,
          harness: null,
          turnCapUnit: 'tool_calls' as const,
          contextWindow: 262_144,
        },
      ],
    };
    const resolver = new FakeModelCompletion(new Map([['fake', route]]));
    const prepared = await resolver.prepare({ route: 'fake', model: 'm' });
    Object.assign(limit, { maxTurns: 1 });
    route.limits.push({ ...limit, index: 1 });
    Object.assign(route.fallbackCapabilities[0] ?? {}, { contextWindow: 1 });
    expect(prepared?.limits).toEqual([{ ...limit, maxTurns: 40 }]);
    expect(prepared?.fallbackCapabilities?.[0]?.contextWindow).toBe(262_144);
    expect(Object.isFrozen(prepared?.limits)).toBe(true);
    expect(Object.isFrozen(prepared?.limits?.[0])).toBe(true);
    expect(Object.isFrozen(prepared?.fallbackCapabilities?.[0])).toBe(true);
  });
});
