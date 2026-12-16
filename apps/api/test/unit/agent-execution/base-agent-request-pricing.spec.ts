// pipeline-efficiency #15 — `BaseAgent` prices a run's requests before it
// files the session row, so `agent_sessions.api_cost_usd` and each
// `model_requests.cost_usd` come from the same prices. The session is the sum
// of its requests only when every one is priced; one unpriced request makes it
// the harness's own whole-run figure, else null — never a partial sum.

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type {
  AgentContext,
  AgentResult,
  ModelRequest,
} from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigFromProfile } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import {
  HeadlessRunError,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { requestsOfRollout } from '../../../src/agent-execution/infrastructure/agents/harnesses/codex/rollout.js';
import { RouteRequestPricer } from '../../../src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.js';
import { roundUsd } from '../../../src/models/core/domain/request-cost.js';
import {
  type IModelRequestPricer,
  type PriceRequestsInput,
  type RequestPrice,
  registerModelRequestPricer,
  resetModelRequestPricer,
} from '../../../src/models/core/ports/ModelRequestPricer.port.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeModelRates } from '../../../src/shared/core/ports/__fakes__/FakeModelRates.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import {
  type FixtureSession,
  sessionNamed,
  unpricedCopy,
} from '../../fixtures/cost-baseline/mixed-cost-cr.js';

const config = agentConfigFromProfile('headless-dsh-openrouter-qwen3-8-flash', {
  id: 'a',
  name: 'a',
  type: 'model',
});

function request(index: number, responseId: string | null): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: 'openrouter',
    model: '@preset/rogo-qwen3-8-flash',
    answeredModel: 'qwen/qwen3-8b',
    responseId,
    stopReason: 'toolUse',
    uncachedInputTokens: 1000,
    cachedInputTokens: 9000,
    outputTokens: 500,
    toolCalls: [],
    retries: 0,
    startedAt: '2026-09-25T10:00:00.000Z',
    firstTokenAt: '2026-09-25T10:00:01.000Z',
    endedAt: '2026-09-25T10:00:03.000Z',
    error: null,
  };
}

// Answers from a script and remembers what it was asked.
class ScriptedPricer implements IModelRequestPricer {
  readonly asked: PriceRequestsInput[] = [];
  constructor(private readonly prices: RequestPrice[]) {}
  price(input: PriceRequestsInput): Promise<RequestPrice[]> {
    this.asked.push(input);
    return Promise.resolve(this.prices.slice(0, input.requests.length));
  }
}

class Canned extends BaseAgent {
  constructor(
    private readonly outcome: AgentResult | Error,
    agentConfig = config,
  ) {
    super(agentConfig);
  }
  protected doExecute(): Promise<AgentResult> {
    return this.outcome instanceof Error
      ? Promise.reject(this.outcome)
      : Promise.resolve(this.outcome);
  }
}

function context(): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'developer',
    activityRecordId: 'rec-1',
    changeRequestId: 'cr-1',
    changeRequestNumber: 3,
    changeRequestTitle: 'Record payments',
    changeRequestSlug: 'record-payments',
    changeRequestBranch: 'feature/cr-3-record-payments',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-3-record-payments',
    activityRole: 'coder',
    activityOutputShape: 'structured',
    structuredContract: null,
    stepKey: 'default-phase-1--developer/cycle-1',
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

function finished(estimatedCost: number | null, requests: ModelRequest[]): AgentResult {
  return {
    status: 'success',
    outputData: null,
    artifacts: [],
    session: {
      model: 'openrouter/@preset/rogo-qwen3-8-flash',
      provider: 'openrouter',
      estimatedCost,
      tokenUsage: { inputTokens: 20_000, outputTokens: 1000, totalTokens: 21_000 },
      requests,
    },
  };
}

function wire(pricer: IModelRequestPricer | null) {
  const store = createInMemoryStore();
  const traces = new FakeAgentTraceRepository();
  registerSessionTracker(new FakeSessionTracker(store));
  registerAgentTraceRepository(traces);
  if (pricer !== null) registerModelRequestPricer(pricer);
  const row = () => {
    const [first] = store.agentSessions.values();
    if (first === undefined) throw new Error('no session row was written');
    return first;
  };
  return { traces, row };
}

afterEach(() => {
  resetSessionTracker();
  resetAgentTraceRepository();
  resetModelRequestPricer();
});

describe('BaseAgent — a finished run’s requests are priced before the session is filed', () => {
  it('files the sum of its requests when every one is priced, and hands the prices on', async () => {
    const pricer = new ScriptedPricer([
      { costUsd: 0.1, costSource: 'charged' },
      { costUsd: 0.2, costSource: 'estimated' },
    ]);
    const { row } = wire(pricer);

    const result = await new Canned(
      finished(null, [request(1, 'gen-1'), request(2, null)]),
    ).execute(context());

    expect(row().apiCostUsd).toBe(0.3);
    expect(result.session?.estimatedCost).toBe(0.3);
    expect(result.session?.requests?.map((r) => [r.costUsd, r.costSource])).toEqual([
      [0.1, 'charged'],
      [0.2, 'estimated'],
    ]);
    // Asked by the route and the run's credential mode — never by harness.
    expect(pricer.asked[0]).toMatchObject({ route: 'openrouter', authMode: 'api_key' });
  });

  it('files null — never a partial sum — when a request is unpriced', async () => {
    const { row } = wire(
      new ScriptedPricer([
        { costUsd: 0.1, costSource: 'charged' },
        { costUsd: null, costSource: null },
      ]),
    );
    await new Canned(finished(null, [request(1, 'gen-1'), request(2, null)])).execute(context());
    expect(row().apiCostUsd).toBeNull();
  });

  it('keeps the harness’s own whole-run figure when a request is unpriced', async () => {
    const { row } = wire(new ScriptedPricer([{ costUsd: null, costSource: null }]));
    await new Canned(finished(0.9, [request(1, null)])).execute(context());
    expect(row().apiCostUsd).toBe(0.9);
  });

  it('with no pricer wired, files the run’s own figure and leaves the requests unpriced', async () => {
    const { row } = wire(null);
    const result = await new Canned(finished(null, [request(1, 'gen-1')])).execute(context());
    expect(row().apiCostUsd).toBeNull();
    expect(result.session?.requests?.[0]?.costUsd).toBeUndefined();
  });

  it('asks nothing of a run that recorded no requests (Claude Code prices itself)', async () => {
    const pricer = new ScriptedPricer([]);
    const { row } = wire(pricer);
    await new Canned(finished(0.42, [])).execute(context());
    expect(row().apiCostUsd).toBe(0.42);
    expect(pricer.asked).toHaveLength(0);
  });
});

describe('BaseAgent — a run that died is priced the same way', () => {
  it('files the priced sum and records each request with its cost', async () => {
    const partial: RunResult = {
      finalText: '',
      sessionId: 'dsh-1',
      model: 'openrouter/@preset/rogo-qwen3-8-flash',
      provider: 'openrouter',
      usage: { inputTokens: 20_000, outputTokens: 1000, totalTokens: 21_000 },
      totalCostUsd: null,
      numTurns: 1,
      durationMs: 5000,
      stopReason: 'error',
      transcript: [],
      turns: [],
      requests: [request(1, 'gen-1'), request(2, 'gen-2')],
    };
    const { row, traces } = wire(
      new ScriptedPricer([
        { costUsd: 0.25, costSource: 'charged' },
        { costUsd: 0.5, costSource: 'charged' },
      ]),
    );
    const error = new HeadlessRunError(new Error('turn failed: upstream'), partial);

    await expect(new Canned(error).execute(context())).rejects.toBe(error);

    expect(row().apiCostUsd).toBe(0.75);
    expect(traces.requests.map((r) => [r.responseId, r.costUsd, r.costSource])).toEqual([
      ['gen-1', 0.25, 'charged'],
      ['gen-2', 0.5, 'charged'],
    ]);
  });
});

// CR-14's cost baseline (plan phase P1): the final filing of the mixed fixture's sessions
// (`test/fixtures/cost-baseline/mixed-cost-cr.ts`), pinned on today's finalizer and pricing code.
// Every later edit to one of these expectations carries `// moved by <plan step id>: <why>` beside
// it; the mixed fixture's expectations never move in CR-14.

// The session's requests as the harness hands them over, and a pricer answering today's prices.
function drive(session: FixtureSession) {
  const pricer = new ScriptedPricer(
    session.requests.map((r) => ({
      costUsd: r.costUsd ?? null,
      costSource: r.costSource ?? null,
    })),
  );
  return { pricer, requests: session.requests.map((r) => unpricedCopy(r)) };
}

describe('cost baseline — the fixture sessions are filed as today', () => {
  it('files the request sum: two charged requests and one estimated', async () => {
    const { pricer, requests } = drive(sessionNamed('session-dev'));
    const { row } = wire(pricer);
    const result = await new Canned(finished(null, requests)).execute(context());
    expect(row().apiCostUsd).toBe(0.0345);
    expect(result.session?.requests?.map((r) => [r.index, r.costUsd, r.costSource])).toEqual([
      [1, 0.012, 'charged'],
      [2, 0.018, 'charged'],
      [3, 0.0045, 'estimated'],
    ]);
  });

  it('files the resumed drive from its own requests only', async () => {
    const { pricer, requests } = drive(sessionNamed('session-dev-resumed'));
    const { row } = wire(pricer);
    await new Canned(finished(null, requests)).execute(context());
    expect(row().apiCostUsd).toBe(0.015);
    expect(pricer.asked[0]?.requests.map((r) => r.responseId)).toEqual([
      'gen-dev-resumed-1',
      'gen-dev-resumed-2',
    ]);
  });

  it('files the failed attempt at the harness’s whole-run figure when a request is unpriced', async () => {
    const session = sessionNamed('session-final');
    const { pricer, requests } = drive(session);
    const partial: RunResult = {
      finalText: '',
      sessionId: 'dsh-final',
      model: 'openrouter/@preset/rogo-qwen3-8-flash',
      provider: 'openrouter',
      usage: { inputTokens: 10_000, outputTokens: 500, totalTokens: 10_500 },
      totalCostUsd: session.harnessCost,
      numTurns: 1,
      durationMs: 5000,
      stopReason: 'error',
      transcript: [],
      turns: [],
      requests,
    };
    const { row, traces } = wire(pricer);
    const error = new HeadlessRunError(new Error('turn failed: upstream'), partial);

    await expect(new Canned(error).execute(context())).rejects.toBe(error);

    expect(row().apiCostUsd).toBe(0.05);
    expect(traces.requests.map((r) => [r.index, r.costUsd, r.costSource])).toEqual([
      [1, 0.011, 'charged'],
      [2, null, null],
    ]);
  });

  it('files the SDK’s own figure for a run with no requests and asks the pricer nothing', async () => {
    const session = sessionNamed('session-design');
    const pricer = new ScriptedPricer([]);
    const { row } = wire(pricer);
    await new Canned(finished(session.harnessCost, session.requests)).execute(context());
    expect(row().apiCostUsd).toBe(0.42);
    expect(pricer.asked).toHaveLength(0);
  });

  it('files null for a run with no requests and no figure of its own', async () => {
    const session = sessionNamed('session-review');
    const pricer = new ScriptedPricer([]);
    const { row } = wire(pricer);
    await new Canned(finished(session.harnessCost, session.requests)).execute(context());
    expect(row().apiCostUsd).toBeNull();
    expect(pricer.asked).toHaveLength(0);
  });
});

// CR-14 (P2.S8): a subscription run's requests priced at model rates are filed as estimates, and
// the session is their sum — or, with one unpriced, the harness's own figure, else null. The run
// is Codex on the ChatGPT plan, so the pricer is asked with `authMode: 'subscription'`.
const planConfig = agentConfigFromProfile('headless-codex-gpt-6-1-sol', {
  id: 'p',
  name: 'p',
  type: 'model',
});

function planRequest(index: number, model: string): ModelRequest {
  return {
    ...request(index, `resp-${String(index)}`),
    provider: null,
    model,
    answeredModel: null,
    uncachedInputTokens: 24_891,
    cachedInputTokens: 7808,
    outputTokens: 175,
  };
}

function planPricer() {
  return new RouteRequestPricer({
    registry: { provider: () => Promise.resolve(null) },
    env: {},
    modelRates: new FakeModelRates({
      'gpt-6.1-sol': {
        prompt: 0.000_002,
        completion: 0.000_01,
        cacheRead: 0.000_000_1,
        request: 0,
      },
    }),
  });
}

describe('BaseAgent — subscription requests at model rates are filed as estimates (CR-14)', () => {
  it('hands each request’s estimate on to be recorded and files their sum on the session', async () => {
    const { row } = wire(planPricer());
    const result = await new Canned(
      finished(null, [planRequest(1, 'gpt-6.1-sol'), planRequest(2, 'gpt-6.1-sol')]),
      planConfig,
    ).execute(context());
    expect(row().apiCostUsd).toBe(0.104_625_6);
    expect(result.session?.requests?.map((r) => [r.costUsd, r.costSource])).toEqual([
      [0.052_312_8, 'estimated'],
      [0.052_312_8, 'estimated'],
    ]);
  });

  it('falls back to the whole-run figure, else null, when one request has no rates', async () => {
    const withFigure = wire(planPricer());
    await new Canned(
      finished(0.3, [planRequest(1, 'gpt-6.1-sol'), planRequest(2, 'unknown-model')]),
      planConfig,
    ).execute(context());
    expect(withFigure.row().apiCostUsd).toBe(0.3);
    resetSessionTracker();
    const without = wire(planPricer());
    await new Canned(
      finished(null, [planRequest(1, 'gpt-6.1-sol'), planRequest(2, 'unknown-model')]),
      planConfig,
    ).execute(context());
    expect(without.row().apiCostUsd).toBeNull();
  });
  it('records a died run’s requests with their estimates, and files their sum', async () => {
    const partial: RunResult = {
      finalText: '',
      sessionId: 'plan-1',
      model: 'gpt-6.1-sol',
      provider: 'chatgpt',
      usage: { inputTokens: 65_398, outputTokens: 350, totalTokens: 65_748 },
      totalCostUsd: null,
      numTurns: 1,
      durationMs: 5000,
      stopReason: 'error',
      transcript: [],
      turns: [],
      requests: [planRequest(1, 'gpt-6.1-sol'), planRequest(2, 'gpt-6.1-sol')],
    };
    const { row, traces } = wire(planPricer());
    const error = new HeadlessRunError(new Error('turn failed'), partial);
    await expect(new Canned(error, planConfig).execute(context())).rejects.toBe(error);
    expect(row().apiCostUsd).toBe(0.104_625_6);
    expect(traces.requests.map((r) => [r.index, r.costUsd, r.costSource])).toEqual([
      [1, 0.052_312_8, 'estimated'],
      [2, 0.052_312_8, 'estimated'],
    ]);
  });
});

// CR-15: Codex's null-start requests, read off the pinned runtime's rollout, priced by the real
// pricer on the plan: each an estimate at the exact model's rates, and the session the
// ten-decimal sum of what the requests store — or, with one unpriced, the whole-run fallback.
const ROLLOUT = path.join(import.meta.dirname, '../../fixtures/codex/rollout-0.159.3.jsonl');
// eslint-disable-next-line security/detect-non-literal-fs-filename -- the repo's own fixture.
const rolloutRequests = requestsOfRollout(await readFile(ROLLOUT, 'utf8'));

const SOL_RATES = { prompt: 0.000_002, completion: 0.000_01, cacheRead: 0.000_000_1, request: 0 };

function ratesPricer(rates: FakeModelRates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES })) {
  return new RouteRequestPricer({
    registry: { provider: () => Promise.resolve(null) },
    env: {},
    modelRates: rates,
  });
}

const storedSum = (requests: readonly ModelRequest[]): number =>
  roundUsd(requests.reduce((sum, r) => sum + (r.costUsd ?? Number.NaN), 0));

function codexPartial(requests: ModelRequest[]): RunResult {
  return {
    finalText: '',
    sessionId: 'codex-1',
    model: 'gpt-6.1-sol',
    provider: 'chatgpt',
    usage: { inputTokens: 1_062_624, outputTokens: 1811, totalTokens: 1_064_435 },
    totalCostUsd: null,
    numTurns: 1,
    durationMs: 5000,
    stopReason: 'error',
    transcript: [],
    turns: [],
    requests,
  };
}

describe('BaseAgent — Codex’s null-start requests at model rates (CR-15)', () => {
  it('estimates each request at its exact model and files the stored-scale sum', async () => {
    expect(rolloutRequests).toHaveLength(11);
    const pricer = ratesPricer();
    const { row } = wire(pricer);
    const result = await new Canned(finished(null, rolloutRequests), planConfig).execute(context());
    const priced = result.session?.requests ?? [];
    expect(priced).toHaveLength(11);
    expect(priced.every((r) => r.costSource === 'estimated' && typeof r.costUsd === 'number')).toBe(
      true,
    );
    expect(priced.every((r) => r.startedAt === null)).toBe(true);
    expect(row().apiCostUsd).toBe(0.504_19);
    // The amounts the requests are recorded with, summed at the columns' scale.
    expect(row().apiCostUsd).toBe(storedSum(priced));
    expect(priced.every((r) => r.costUsd === roundUsd(r.costUsd ?? Number.NaN))).toBe(true);
  });

  it.each([
    ['another case', 'GPT-6.1-SOL'],
    ['a dated suffix', 'gpt-6.1-sol-2026-01-05'],
    ['a provider prefix', 'openai/gpt-6.1-sol'],
  ])('a model by %s is not matched; the session stays NULL, never zero', async (_label, model) => {
    const requests = rolloutRequests.map((r, i) => (i === 3 ? { ...r, model } : r));
    const { row } = wire(ratesPricer());
    await new Canned(finished(null, requests), planConfig).execute(context());
    expect(row().apiCostUsd).toBeNull();
  });

  it('a null model, missing cache rates or a failed rate read leaves the session NULL', async () => {
    const nullModel = wire(ratesPricer());
    await new Canned(
      finished(
        null,
        rolloutRequests.map((r, i) => (i === 0 ? { ...r, model: null } : r)),
      ),
      planConfig,
    ).execute(context());
    expect(nullModel.row().apiCostUsd).toBeNull();
    resetSessionTracker();

    const noCache = wire(
      ratesPricer(new FakeModelRates({ 'gpt-6.1-sol': { ...SOL_RATES, cacheRead: null } })),
    );
    const noCacheResult = await new Canned(finished(null, rolloutRequests), planConfig).execute(
      context(),
    );
    expect(noCache.row().apiCostUsd).toBeNull();
    // The first request read nothing from the cache, so it alone is priced: the session is still
    // no partial sum.
    expect(noCacheResult.session?.requests?.[0]?.costSource).toBe('estimated');
    resetSessionTracker();

    const failing = new FakeModelRates();
    failing.answer = () => Promise.reject(new Error('rates store down'));
    const failed = wire(ratesPricer(failing));
    const failedResult = await new Canned(finished(null, rolloutRequests), planConfig).execute(
      context(),
    );
    expect(failed.row().apiCostUsd).toBeNull();
    expect(failedResult.session?.requests?.every((r) => r.costUsd == null)).toBe(true);
  });

  it('keeps the whole-run figure when a retained request is unpriced', async () => {
    const { row } = wire(ratesPricer());
    const requests = rolloutRequests.map((r, i) => (i === 10 ? { ...r, model: 'unknown' } : r));
    await new Canned(finished(0.7, requests), planConfig).execute(context());
    expect(row().apiCostUsd).toBe(0.7);
  });

  it('a resumed drive’s subset sums only its own requests', async () => {
    const resumed = rolloutRequests.filter((r) => r.index > 7);
    const { row } = wire(ratesPricer());
    const result = await new Canned(finished(null, resumed), planConfig).execute(context());
    const priced = result.session?.requests ?? [];
    expect(priced.map((r) => r.index)).toEqual([8, 9, 10, 11]);
    expect(row().apiCostUsd).toBe(storedSum(priced));
    expect(row().apiCostUsd).toBeLessThan(0.504_19);
  });

  it('a failed drive files only the requests it completed', async () => {
    const completed = rolloutRequests.slice(0, 5);
    const { row, traces } = wire(ratesPricer());
    const error = new HeadlessRunError(new Error('turn failed'), codexPartial(completed));
    await expect(new Canned(error, planConfig).execute(context())).rejects.toBe(error);
    expect(traces.requests.map((r) => [r.index, r.costSource])).toEqual(
      [1, 2, 3, 4, 5].map((i) => [i, 'estimated']),
    );
    expect(row().apiCostUsd).toBe(storedSum(traces.requests));
  });
});
