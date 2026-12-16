// CR-17 D4 — the carriage that feeds a session row's cached-input count. Continuation repair and a
// hosted Claude session write it from what reaches them; each hop keeps an absent count absent
// (unknown), never a fabricated 0, and keeps a measured 0 as 0.

import { sessionEventSchema } from '@rogo/api-schemas';
import pino, { type Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ModelRequest, TokenUsage } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  AgentSession,
  AgentSessionParams,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import type { RunResult } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { ClaudeSdkInteractiveSession } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/ClaudeSdkInteractiveSession.js';
import { aggregateContinuationRuns } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/continuation-accounting.js';
import { noRun } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/headless-host.js';
import { FeatureRunRecorder } from '../../../src/agent-execution/infrastructure/agents/sessions/feature-run-recorder.js';
import { SessionTurnFold } from '../../../src/agent-execution/infrastructure/agents/sessions/session-turns.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import {
  type IModelRequestPricer,
  registerModelRequestPricer,
  resetModelRequestPricer,
} from '../../../src/models/core/ports/ModelRequestPricer.port.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';

const quiet = (): Logger => pino({ level: 'silent' });

// The SDK's `query()` over hand-built messages (no live SDK, no credentials).
function stubSdk(messages: Record<string, unknown>[]) {
  return {
    query: () => {
      let i = 0;
      const handle = {
        [Symbol.asyncIterator]: () => ({
          next: (): Promise<IteratorResult<Record<string, unknown>>> => {
            const value = messages[i++];
            return Promise.resolve(
              value === undefined ? { value: undefined, done: true } : { value, done: false },
            );
          },
        }),
        interrupt: () => Promise.resolve(),
        streamInput: () => Promise.resolve(),
      };
      return handle;
    },
  };
}

// A hosted session's recorder under a feature's owner.
function recorder(authMode: 'subscription' | 'api_key' | 'none'): FeatureRunRecorder {
  return new FeatureRunRecorder(
    {
      owner: featureOwner('cr-intake', 'intake-1', 'customer-1'),
      agentId: 'agent-1',
      model: 'claude-sonnet-4',
      authMode,
      subscriptionId: authMode === 'subscription' ? 'claude_code' : null,
      cwd: '/wt',
      readOnlyDirs: [],
      correlationId: null,
    },
    quiet(),
  );
}

function drive(usage: TokenUsage): RunResult {
  return { ...noRun(), usage, totalCostUsd: 0.1 };
}

function tick(fields: { inputTokens: number; outputTokens: number; cachedInputTokens?: number }) {
  return {
    kind: 'usage.tick' as const,
    actor: 'system' as const,
    scope: 'session' as const,
    costUsd: 0.2,
    ...fields,
  };
}

describe('aggregateContinuationRuns — the cached count across drives', () => {
  it('sums the cached count when every drive reported one', () => {
    const sum = aggregateContinuationRuns([
      drive({ inputTokens: 100, outputTokens: 5, totalTokens: 105, cachedInputTokens: 60 }),
      drive({ inputTokens: 200, outputTokens: 7, totalTokens: 207, cachedInputTokens: 0 }),
    ]);
    expect(sum?.usage).toEqual({
      inputTokens: 300,
      outputTokens: 12,
      totalTokens: 312,
      cachedInputTokens: 60,
    });
  });

  it('leaves it absent when any drive did not report one — never a partial sum', () => {
    const sum = aggregateContinuationRuns([
      drive({ inputTokens: 100, outputTokens: 5, totalTokens: 105, cachedInputTokens: 60 }),
      drive({ inputTokens: 200, outputTokens: 7, totalTokens: 207 }),
    ]);
    expect(sum?.usage).toEqual({ inputTokens: 300, outputTokens: 12, totalTokens: 312 });
    expect(sum?.usage).not.toHaveProperty('cachedInputTokens');
  });
});

describe('SessionTurnFold — the session spend keeps the tick’s cached count', () => {
  it('each session tick replaces the last, cached included, never adding them', () => {
    const fold = new SessionTurnFold(() => '2026-11-05T10:00:00.000Z');
    fold.observe(tick({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 40 }));
    fold.observe(tick({ inputTokens: 300, outputTokens: 20, cachedInputTokens: 250 }));
    expect(fold.spent()?.usage).toEqual({
      inputTokens: 300,
      outputTokens: 20,
      totalTokens: 320,
      cachedInputTokens: 250,
    });
  });

  it('a tick with no cached count leaves the cache unknown; an explicit 0 stays 0', () => {
    const fold = new SessionTurnFold();
    fold.observe(tick({ inputTokens: 100, outputTokens: 10, cachedInputTokens: 40 }));
    fold.observe(tick({ inputTokens: 120, outputTokens: 12 }));
    expect(fold.spent()?.usage).not.toHaveProperty('cachedInputTokens');
    fold.observe(tick({ inputTokens: 130, outputTokens: 13, cachedInputTokens: 0 }));
    expect(fold.spent()?.usage.cachedInputTokens).toBe(0);
  });
});

describe('usage.tick — the optional cached count on the wire', () => {
  const envelope = {
    id: 'evt-1',
    seq: 3,
    ticketId: '11111111-1111-4111-8111-111111111111',
    turnId: 'turn-1',
    ts: '2026-11-05T10:00:00.000Z',
  };

  it('accepts a tick with no cached count, with 0, and with a count, keeping its identity', () => {
    for (const cachedInputTokens of [undefined, 0, 512]) {
      const parsed = sessionEventSchema.parse({
        ...envelope,
        ...tick({
          inputTokens: 1000,
          outputTokens: 10,
          ...(cachedInputTokens !== undefined && { cachedInputTokens }),
        }),
      });
      // The event keeps its own identity in the session's log: id, sequence, ticket.
      expect(parsed).toMatchObject({
        id: 'evt-1',
        seq: 3,
        ticketId: '11111111-1111-4111-8111-111111111111',
        kind: 'usage.tick',
      });
      if (parsed.kind !== 'usage.tick') throw new Error('expected a usage tick');
      expect(parsed.cachedInputTokens).toBe(cachedInputTokens);
    }
  });

  it('refuses a negative or fractional cached count', () => {
    for (const cachedInputTokens of [-1, 1.5]) {
      expect(
        sessionEventSchema.safeParse({
          ...envelope,
          ...tick({ inputTokens: 10, outputTokens: 1, cachedInputTokens }),
        }).success,
      ).toBe(false);
    }
  });
});

describe('ClaudeSdkInteractiveSession — the turn-end tick carries the cached count', () => {
  let prevKey: string | undefined;
  beforeEach(() => {
    prevKey = process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    process.env['CLAUDE_CODE_OAUTH_TOKEN'] = 'test-token';
  });
  afterEach(() => {
    if (prevKey === undefined) delete process.env['CLAUDE_CODE_OAUTH_TOKEN'];
    else process.env['CLAUDE_CODE_OAUTH_TOKEN'] = prevKey;
  });

  const params: AgentSessionParams = {
    cwd: '/data/worktrees/cr-1',
    initialPrompt: 'Start.',
    model: 'claude-sonnet-4',
    permissionMode: 'default',
    authMode: 'subscription',
  };

  it('forwards the SDK’s cached input over the same interval as input and output', async () => {
    const session = new ClaudeSdkInteractiveSession('ias_cache', params, quiet());
    session.start(
      stubSdk([
        { type: 'system', subtype: 'init', session_id: 'prov-1' },
        {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'done',
          session_id: 'prov-1',
          total_cost_usd: 0.8,
          usage: { input_tokens: 10, cache_read_input_tokens: 300, output_tokens: 5 },
        },
      ]) as unknown as Parameters<typeof session.start>[0],
      { spawnDepth: 1, concurrent: 3 },
    );
    const events: SessionEventBody[] = [];
    for await (const event of session.events()) events.push(event);
    const usage = events.find((e) => e.kind === 'usage.tick');
    expect(usage).toMatchObject({
      kind: 'usage.tick',
      scope: 'session',
      inputTokens: 310,
      outputTokens: 5,
      cachedInputTokens: 300,
    });
  });
});

describe('FeatureRunRecorder — a hosted session’s row', () => {
  let store: InMemoryStore;

  beforeEach(() => {
    store = createInMemoryStore();
    registerSessionTracker(new FakeSessionTracker(store));
  });
  afterEach(() => {
    resetSessionTracker();
  });

  const session = {} as unknown as AgentSession;

  it('opens with the run’s auth mode and ends with the fold’s cached count', async () => {
    const run = recorder('subscription');
    run.start();
    run.observe(tick({ inputTokens: 900, outputTokens: 30, cachedInputTokens: 700 }));
    await run.finish(session);
    const [row] = [...store.agentSessions.values()];
    expect(row).toMatchObject({
      authMode: 'subscription',
      tokensInput: 900,
      tokensOutput: 30,
      tokensCachedInput: 700,
      apiCostUsd: 0.2,
      status: 'success',
    });
  });

  it('a hosted session whose ticks report no cache files NULL, not 0', async () => {
    const run = recorder('api_key');
    run.start();
    run.observe(tick({ inputTokens: 50, outputTokens: 5 }));
    await run.finish(session);
    const [row] = [...store.agentSessions.values()];
    expect(row).toMatchObject({ authMode: 'api_key', tokensCachedInput: null });
    // A key route names no subscription (tokens-and-cost-everywhere 6.1).
    expect(row?.subscriptionId).toBeNull();
  });

  // tokens-and-cost-everywhere 6.1: a hosted session knows its link at open and writes it.
  it('a hosted session on its plan opens its row naming the subscription', async () => {
    const run = recorder('subscription');
    run.start();
    await run.finish(session);
    const [row] = [...store.agentSessions.values()];
    expect(row).toMatchObject({ authMode: 'subscription', subscriptionId: 'claude_code' });
  });

  it('a late second finish files nothing more: the row is ended once', async () => {
    const run = recorder('subscription');
    run.start();
    run.observe(tick({ inputTokens: 10, outputTokens: 1, cachedInputTokens: 2 }));
    await run.finish(session);
    run.observe(tick({ inputTokens: 99, outputTokens: 9, cachedInputTokens: 50 }));
    await run.finish(session);
    const rows = [...store.agentSessions.values()];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tokensInput: 10, tokensCachedInput: 2 });
  });
});

function grokTurn(index: number, priced: number | null): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: null,
    model: 'grok-4.6',
    answeredModel: null,
    responseId: null,
    stopReason: null,
    uncachedInputTokens: 100,
    cachedInputTokens: 50,
    outputTokens: 10,
    toolCalls: [],
    retries: 0,
    startedAt: null,
    firstTokenAt: null,
    endedAt: null,
    error: null,
    ...(priced !== null && { costUsd: priced, costSource: 'estimated' as const }),
  };
}

function sessionWith(requests: ModelRequest[]): AgentSession {
  return {
    recordedRequests: () => Promise.resolve({ requests, route: null }),
  } as unknown as AgentSession;
}

function pricer(answer: IModelRequestPricer['price']): { asked: number[][] } {
  const asked: number[][] = [];
  registerModelRequestPricer({
    price: (input) => {
      asked.push(input.requests.map((r) => r.index));
      return answer(input);
    },
  });
  return { asked };
}

// CR-16 R2/D4 — a hosted session's requests carrying their own reported price (Grok's ticks, read
// as estimated USD) reach the trace port with it kept, and the session port files their sum, or the
// whole-run fallback when the rest could not be priced. Recording itself is unchanged: one batch per
// session, sent once (dm-15-trace-persistence-best-effort).
describe('FeatureRunRecorder — a hosted session’s reported request prices', () => {
  let store: InMemoryStore;
  let traces: FakeAgentTraceRepository;

  beforeEach(() => {
    store = createInMemoryStore();
    registerSessionTracker(new FakeSessionTracker(store));
    traces = new FakeAgentTraceRepository();
    registerAgentTraceRepository(traces);
  });
  afterEach(() => {
    resetSessionTracker();
    resetAgentTraceRepository();
    resetModelRequestPricer();
  });

  it('files a preserved estimate at the trace port and the sum at the session port', async () => {
    const { asked } = pricer((input) =>
      Promise.resolve(
        input.requests.map(() => ({ costUsd: 0.3, costSource: 'estimated' as const })),
      ),
    );
    const run = recorder('subscription');
    run.start();
    run.observe(tick({ inputTokens: 300, outputTokens: 20, cachedInputTokens: 100 }));

    await run.finish(sessionWith([grokTurn(1, 1.2), grokTurn(2, null)]));

    expect(asked).toEqual([[2]]);
    const [row] = [...store.agentSessions.values()];
    expect(
      traces.requests.map((r) => [r.agentSessionId, r.index, r.costUsd, r.costSource]),
    ).toEqual([
      [row?.id, 1, 1.2, 'estimated'],
      [row?.id, 2, 0.3, 'estimated'],
    ]);
    expect(row).toMatchObject({ authMode: 'subscription', apiCostUsd: 1.5 });
  });

  it('a mixed batch whose pricer fails keeps the estimate and files the whole-run fallback', async () => {
    const { asked } = pricer(() => Promise.reject(new Error('rates unreachable')));
    const run = recorder('subscription');
    run.start();
    // The fold's whole-run figure is the tick's 0.2.
    run.observe(tick({ inputTokens: 300, outputTokens: 20, cachedInputTokens: 100 }));

    await run.finish(sessionWith([grokTurn(1, 1.2), grokTurn(2, null)]));

    expect(asked).toEqual([[2]]);
    expect(traces.requests.map((r) => [r.index, r.costUsd ?? null, r.costSource ?? null])).toEqual([
      [1, 1.2, 'estimated'],
      [2, null, null],
    ]);
    const [row] = [...store.agentSessions.values()];
    expect(row).toMatchObject({ apiCostUsd: 0.2 });
  });

  it('files NULL, never a partial sum, when there is no whole-run figure to fall back on', async () => {
    pricer(() => Promise.reject(new Error('rates unreachable')));
    const run = recorder('subscription');
    run.start();

    await run.finish(sessionWith([grokTurn(1, 1.2), grokTurn(2, null)]));

    const [row] = [...store.agentSessions.values()];
    expect(row?.apiCostUsd).toBeNull();
    expect(traces.requests.map((r) => r.costUsd ?? null)).toEqual([1.2, null]);
  });

  it('a repeated finish sends the request batch once', async () => {
    pricer((input) =>
      Promise.resolve(
        input.requests.map(() => ({ costUsd: 0.3, costSource: 'estimated' as const })),
      ),
    );
    const run = recorder('subscription');
    run.start();
    const session = sessionWith([grokTurn(1, 1.2), grokTurn(2, null)]);

    await run.finish(session);
    await run.finish(session);

    expect(traces.requests.map((r) => r.index)).toEqual([1, 2]);
    expect([...store.agentSessions.values()]).toHaveLength(1);
  });
});
