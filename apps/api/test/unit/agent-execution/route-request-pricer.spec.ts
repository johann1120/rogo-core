// pipeline-efficiency #15 — the route pricer, against a fake HTTP. No network:
// every request the pricer sends lands in `calls` and is answered from a
// script. The rules under test: a free route is 0, the provider's own record
// is `charged`, the route's rates are `estimated` (cache reads at the cached
// rate), and anything it cannot price is null — never a throw. A route's URL
// is its provider row; its key is the env, read when the run is priced.

import type { Logger } from 'pino';
import { describe, expect, it, vi } from 'vitest';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import {
  chargeOf,
  MAX_STORED_USD,
  RouteRequestPricer,
  type RouteRequestPricerOptions,
} from '../../../src/agent-execution/infrastructure/agents/pricing/RouteRequestPricer.js';
import { frozenRates, type SnapshotRateRow } from '../../../src/models/core/domain/model-rates.js';
import { ModelRatesService } from '../../../src/models/core/model-rates/model-rates.js';
import type { PriceRequestsInput } from '../../../src/models/core/ports/ModelRequestPricer.port.js';
import { FakeModelRateOverrides } from '../../../src/shared/core/ports/__fakes__/FakeModelRateOverrides.js';
import { FakeModelRates } from '../../../src/shared/core/ports/__fakes__/FakeModelRates.js';
import {
  type FakeProvider,
  FakeProviderRegistry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const PROVIDERS: FakeProvider[] = [
  { id: 'openrouter', kind: 'openrouter', baseURL: 'https://openrouter.test/api/v1' },
  { id: 'ollama', kind: 'openai_compatible', baseURL: 'http://ml01.test:11434/v1' },
];

// The box's credentials: openrouter has a key, ollama none.
const ENV = { ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or-test' };

function request(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    index: 1,
    prompt: 1,
    provider: 'openrouter',
    model: '@preset/rogo-qwen3-8-flash',
    answeredModel: 'qwen/qwen3-8b',
    responseId: 'gen-1',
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
    ...overrides,
  };
}

type Reply = { status: number; body?: unknown } | Error;

interface Call {
  url: string;
  authorization: string | null;
}

// A scripted HTTP: `routes` maps a URL to the replies it gives, in order; the
// last one repeats. An unscripted URL is a 404.
function fakeHttp(routes: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const seen = new Map<string, number>();
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    const headers = new Headers(init?.headers);
    calls.push({ url, authorization: headers.get('authorization') });
    const script = new Map(Object.entries(routes)).get(url) ?? [{ status: 404 }];
    const n = seen.get(url) ?? 0;
    seen.set(url, n + 1);
    const reply = script[Math.min(n, script.length - 1)] ?? { status: 404 };
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve(
      new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
        status: reply.status,
      }),
    );
  };
  return { fetch, calls };
}

const GEN = (id: string) => `https://openrouter.test/api/v1/generation?id=${id}`;
const MODELS = 'https://openrouter.test/api/v1/models';

const modelsBody = {
  data: [
    {
      id: 'qwen/qwen3-8b',
      canonical_slug: 'qwen/qwen3-8b-04-28',
      pricing: {
        prompt: '0.0000001',
        completion: '0.0000004',
        input_cache_read: '0.00000001',
      },
    },
    { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } },
    { id: 'nocache/model', pricing: { prompt: '0.0000001', completion: '0.0000004' } },
  ],
};

function pricer(
  routes: Record<string, Reply[]>,
  overrides: Partial<RouteRequestPricerOptions> = {},
) {
  const http = fakeHttp(routes);
  const slept: number[] = [];
  let clock = 0;
  const instance = new RouteRequestPricer({
    registry: new FakeProviderRegistry({ providers: PROVIDERS }),
    env: ENV,
    fetch: http.fetch,
    now: () => clock,
    sleep: (ms) => {
      slept.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    ...overrides,
  });
  return { instance, calls: http.calls, slept };
}

function input(requests: ModelRequest[], extra: Partial<PriceRequestsInput> = {}) {
  return { requests, route: 'openrouter', authMode: 'api_key' as const, ...extra };
}

describe('RouteRequestPricer — free routes', () => {
  it('prices every request of an authMode "none" run at 0, asking nobody', async () => {
    const { instance, calls } = pricer({});
    const prices = await instance.price(input([request()], { authMode: 'none' }));
    expect(prices).toEqual([{ costUsd: 0, costSource: null }]);
    expect(calls).toHaveLength(0);
  });

  it('prices a request on a route that declares no key at 0', async () => {
    const { instance, calls } = pricer({});
    const prices = await instance.price(
      input([request({ provider: 'ollama', responseId: 'chatcmpl-1' })], { route: 'ollama' }),
    );
    expect(prices).toEqual([{ costUsd: 0, costSource: null }]);
    expect(calls).toHaveLength(0);
  });

  it('prices at 0 a request on a route whose key is empty or unset when the run is priced', async () => {
    const charge = { [GEN('gen-1')]: [{ status: 200, body: { data: { total_cost: 0.01 } } }] };
    for (const env of [{ ...ENV, ROGO_PROVIDER_OPENROUTER_KEY: '' }, {}]) {
      const { instance, calls } = pricer(charge, { env });
      expect(await instance.price(input([request()]))).toEqual([{ costUsd: 0, costSource: null }]);
      expect(calls).toHaveLength(0);
    }
  });

  it('reads the key on every run, not once: a key emptied since the last run makes the route free', async () => {
    const env: Record<string, string> = { ...ENV };
    const { instance, calls } = pricer(
      { [GEN('gen-1')]: [{ status: 200, body: { data: { total_cost: 0.01 } } }] },
      { env },
    );
    expect(await instance.price(input([request()]))).toEqual([
      { costUsd: 0.01, costSource: 'charged' },
    ]);
    env['ROGO_PROVIDER_OPENROUTER_KEY'] = '';
    expect(await instance.price(input([request()]))).toEqual([{ costUsd: 0, costSource: null }]);
    expect(calls).toHaveLength(1);
  });
});

describe('RouteRequestPricer — the provider’s own record of the charge', () => {
  it('reads total_cost from the generation record, with the route’s key, as charged', async () => {
    const { instance, calls } = pricer({
      [GEN('gen-1')]: [{ status: 200, body: { data: { id: 'gen-1', total_cost: 0.000_123 } } }],
    });
    const prices = await instance.price(input([request()]));
    expect(prices).toEqual([{ costUsd: 0.000_123, costSource: 'charged' }]);
    expect(calls).toEqual([{ url: GEN('gen-1'), authorization: 'Bearer sk-or-test' }]);
  });

  it('waits for a record that is not there yet (404) and asks again', async () => {
    const { instance, slept } = pricer({
      [GEN('gen-1')]: [{ status: 404 }, { status: 200, body: { data: { total_cost: 0.002 } } }],
    });
    const prices = await instance.price(input([request()]));
    expect(prices).toEqual([{ costUsd: 0.002, costSource: 'charged' }]);
    expect(slept).toEqual([1000]);
  });

  it('does not ask again on a refusal that will not change (401)', async () => {
    const { instance, calls, slept } = pricer({ [GEN('gen-1')]: [{ status: 401 }] });
    await instance.price(input([request({ answeredModel: null, model: 'unknown/model' })]));
    expect(calls.filter((c) => c.url === GEN('gen-1'))).toHaveLength(1);
    expect(slept).toEqual([]);
  });

  it('adds the upstream cost under bring-your-own-key, and is unpriced without it', () => {
    expect(
      chargeOf({ data: { total_cost: 0.0001, is_byok: true, upstream_inference_cost: 0.002 } }),
    ).toBe(0.0021);
    expect(
      chargeOf({ data: { total_cost: 0.0001, is_byok: true, upstream_inference_cost: null } }),
    ).toBeNull();
    expect(chargeOf({ data: { total_cost: 'x' } })).toBeNull();
    expect(chargeOf(null)).toBeNull();
  });

  it('uses the run’s route for a request that recorded none', async () => {
    const { instance, calls } = pricer({
      [GEN('gen-9')]: [{ status: 200, body: { data: { total_cost: 0.01 } } }],
    });
    const prices = await instance.price(input([request({ provider: null, responseId: 'gen-9' })]));
    expect(prices[0]?.costUsd).toBe(0.01);
    expect(calls[0]?.url).toBe(GEN('gen-9'));
  });
});

describe('RouteRequestPricer — the route’s rates, as an estimate', () => {
  it('prices from the answered model’s rates, cache reads at the cached rate, when no record exists', async () => {
    const { instance } = pricer({
      [GEN('gen-1')]: [{ status: 404 }],
      [MODELS]: [{ status: 200, body: modelsBody }],
    });
    const prices = await instance.price(input([request()]));
    expect(prices).toEqual([{ costUsd: 0.000_39, costSource: 'estimated' }]);
  });

  it('prices by rates a request that kept no response id', async () => {
    const { instance, calls } = pricer({ [MODELS]: [{ status: 200, body: modelsBody }] });
    const prices = await instance.price(input([request({ responseId: null })]));
    expect(prices[0]).toEqual({ costUsd: 0.000_39, costSource: 'estimated' });
    expect(calls.map((c) => c.url)).toEqual([MODELS]);
  });

  it('finds a model by its canonical slug too', async () => {
    const { instance } = pricer({ [MODELS]: [{ status: 200, body: modelsBody }] });
    const prices = await instance.price(
      input([request({ responseId: null, answeredModel: 'qwen/qwen3-8b-04-28' })]),
    );
    expect(prices[0]?.costSource).toBe('estimated');
  });

  it('is unpriced when the route names no cached rate and the request read from the cache', async () => {
    const { instance } = pricer({ [MODELS]: [{ status: 200, body: modelsBody }] });
    const prices = await instance.price(
      input([request({ responseId: null, answeredModel: null, model: 'nocache/model' })]),
    );
    expect(prices[0]).toEqual({ costUsd: null, costSource: null });
  });

  it('is unpriced for a variable-price model and for a model the route does not list', async () => {
    const { instance } = pricer({ [MODELS]: [{ status: 200, body: modelsBody }] });
    const prices = await instance.price(
      input([
        request({ responseId: null, answeredModel: 'openrouter/auto' }),
        request({ index: 2, responseId: null, answeredModel: 'other/model' }),
      ]),
    );
    expect(prices.map((p) => p.costUsd)).toEqual([null, null]);
  });

  it('reads the rates once for many requests, and reuses them on the next run', async () => {
    const { instance, calls } = pricer({ [MODELS]: [{ status: 200, body: modelsBody }] });
    const many = [1, 2, 3, 4, 5, 6].map((index) => request({ index, responseId: null }));
    await instance.price(input(many));
    await instance.price(input(many));
    expect(calls.filter((c) => c.url === MODELS)).toHaveLength(1);
  });
});

describe('RouteRequestPricer — what stays unpriced', () => {
  it('a failed request with no response id on a billed route', async () => {
    const { instance, calls } = pricer({ [MODELS]: [{ status: 200, body: modelsBody }] });
    const prices = await instance.price(
      input([
        request({
          responseId: null,
          error: 'PI_AI_ERROR: invalid tool-call block',
          uncachedInputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
        }),
      ]),
    );
    expect(prices).toEqual([{ costUsd: null, costSource: null }]);
    expect(calls).toHaveLength(0);
  });

  it('a request on a route no provider row declares, or whose row has no URL on this box', async () => {
    // Both keyed, and both with a URL in the env: a route's URL is its row,
    // never `ROGO_PROVIDER_<ID>_URL`, so neither is asked.
    const { instance, calls } = pricer(
      {},
      {
        registry: new FakeProviderRegistry({
          providers: [...PROVIDERS, { id: 'unset', kind: 'openai_compatible', baseURL: null }],
        }),
        env: {
          ...ENV,
          ROGO_PROVIDER_ELSEWHERE_URL: 'https://elsewhere.test/v1',
          ROGO_PROVIDER_ELSEWHERE_KEY: 'sk-elsewhere',
          ROGO_PROVIDER_UNSET_URL: 'https://unset.test/v1',
          ROGO_PROVIDER_UNSET_KEY: 'sk-unset',
        },
      },
    );
    expect(
      await instance.price(
        input([request({ provider: 'elsewhere' }), request({ index: 2, provider: 'unset' })]),
      ),
    ).toEqual([
      { costUsd: null, costSource: null },
      { costUsd: null, costSource: null },
    ]);
    expect(calls).toHaveLength(0);
  });

  it('never throws: a provider registry that cannot be read leaves the request unpriced', async () => {
    const { instance, calls } = pricer(
      {},
      { registry: { provider: () => Promise.reject(new Error('database unreachable')) } },
    );
    expect(await instance.price(input([request()]))).toEqual([{ costUsd: null, costSource: null }]);
    expect(calls).toHaveLength(0);
  });

  it('never throws: a transport that throws leaves the request unpriced', async () => {
    const { instance } = pricer({
      [GEN('gen-1')]: [new Error('ECONNRESET')],
      [MODELS]: [new Error('ECONNRESET')],
    });
    const prices = await instance.price(input([request()]));
    expect(prices).toEqual([{ costUsd: null, costSource: null }]);
  });

  it('stops waiting on a route once one request has waited out every delay', async () => {
    const { instance, slept } = pricer({}, { limits: { concurrency: 1 } });
    const prices = await instance.price(
      input([
        request({ responseId: 'gen-a', answeredModel: null, model: 'x/y' }),
        request({ index: 2, responseId: 'gen-b', answeredModel: null, model: 'x/y' }),
      ]),
    );
    expect(prices.map((p) => p.costUsd)).toEqual([null, null]);
    // The first waited 1 s, 2 s, 4 s; the second asked once and did not wait.
    expect(slept).toEqual([1000, 2000, 4000]);
  });

  it('stops at its time budget', async () => {
    const { instance, calls } = pricer({}, { limits: { budgetMs: 2500 } });
    const prices = await instance.price(input([request({ answeredModel: null, model: 'x/y' })]));
    expect(prices[0]?.costUsd).toBeNull();
    // Asked, waited 1 s, asked again; a 2 s wait would pass the budget.
    expect(calls.filter((c) => c.url === GEN('gen-1'))).toHaveLength(2);
  });

  it('asks nothing once the activity is cancelled', async () => {
    const { instance, calls } = pricer({});
    const controller = new AbortController();
    controller.abort();
    const prices = await instance.price(input([request()], { signal: controller.signal }));
    expect(prices[0]?.costUsd).toBeNull();
    expect(calls).toHaveLength(0);
  });
});

// ── CR-14 (P2.S8): subscription requests at API-equivalent model rates ─────────────────────────
//
// Before the route path, a subscription request is priced at its model's rates — the override,
// else the snapshot — read once per call through `IModelRates`, as an estimate. `none` stays free
// before any rate is read, `api_key` never asks, and a subscription request model rates cannot
// price takes the route path as before.

const SOL_RATES = { prompt: 0.000_002, completion: 0.000_01, cacheRead: 0.000_000_1, request: 0 };

const SOL_SNAPSHOT: SnapshotRateRow = {
  model: 'gpt-6.1-sol',
  prompt: '0.000002',
  completion: '0.00001',
  cacheRead: '0.0000001',
  source: 'litellm',
  sourceModel: 'gpt-6.1-sol',
  asOf: '2026-11-03',
};

// R4-AC1's request: 32,699 in (7,808 cached) and 175 out on gpt-6.1-sol, on a plan.
function planRequest(overrides: Partial<ModelRequest> = {}): ModelRequest {
  return request({
    provider: null,
    model: 'gpt-6.1-sol',
    answeredModel: null,
    responseId: 'resp-1',
    uncachedInputTokens: 24_891,
    cachedInputTokens: 7808,
    outputTokens: 175,
    ...overrides,
  });
}

function onPlan(requests: ModelRequest[], extra: Partial<PriceRequestsInput> = {}) {
  return { requests, route: null, authMode: 'subscription' as const, ...extra };
}

function fakeLogger() {
  const warn = vi.fn();
  return { warn, logger: { warn, debug: vi.fn(), info: vi.fn() } as unknown as Logger };
}

describe('RouteRequestPricer — subscription requests at model rates (CR-14)', () => {
  it('subscription model rates produce 0.0523128 estimated', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES });
    const { instance, calls } = pricer({}, { modelRates: rates });
    const prices = await instance.price(onPlan([planRequest()]));
    // 24,891 × 0.000002 + 7,808 × 0.0000001 + 175 × 0.00001
    expect(prices).toEqual([{ costUsd: 0.052_312_8, costSource: 'estimated' }]);
    expect(rates.calls.map((c) => c.models)).toEqual([['gpt-6.1-sol']]);
    expect(calls).toHaveLength(0);
  });

  it('override then clear restores snapshot', async () => {
    const overrides = new FakeModelRateOverrides();
    const service = new ModelRatesService({
      snapshot: { read: () => ({ valid: true, rows: [SOL_SNAPSHOT] }) },
      overrides,
      neededModels: ['gpt-6.1-sol'],
    });
    const { instance } = pricer({}, { modelRates: service });
    const one = planRequest({ uncachedInputTokens: 1, cachedInputTokens: 0, outputTokens: 0 });
    await service.set(
      'gpt-6.1-sol',
      { prompt: '0.000003', completion: '0', cacheRead: null },
      'op',
    );
    expect(await instance.price(onPlan([one]))).toEqual([
      { costUsd: 0.000_003, costSource: 'estimated' },
    ]);
    await service.clear('gpt-6.1-sol');
    expect(await instance.price(onPlan([one]))).toEqual([
      { costUsd: 0.000_002, costSource: 'estimated' },
    ]);
  });

  it('reads the rates once per call, for every model its requests name', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES });
    const { instance } = pricer({}, { modelRates: rates });
    await instance.price(
      onPlan([
        planRequest(),
        planRequest({ index: 2 }),
        planRequest({ index: 3, model: 'gpt-6-luna', answeredModel: 'gpt-6-luna-2026-09-22' }),
      ]),
    );
    expect(rates.calls).toHaveLength(1);
    expect(rates.calls[0]?.models).toEqual(['gpt-6.1-sol', 'gpt-6-luna-2026-09-22']);
  });

  it('prices the answered model exactly, and the requested one only when none answered', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES });
    const { instance } = pricer({}, { modelRates: rates });
    const prices = await instance.price(
      onPlan([
        planRequest({ answeredModel: 'gpt-6.1-sol' }),
        // Answered by a model with no rates: never priced at the requested model's.
        planRequest({ index: 2, answeredModel: 'gpt-6.1-sol-2026-09-29' }),
        planRequest({ index: 3, answeredModel: null }),
      ]),
    );
    expect(prices.map((p) => p.costSource)).toEqual(['estimated', null, 'estimated']);
    expect(prices[1]?.costUsd).toBeNull();
  });

  it('leaves unpriced a model with no rates, a failed request and invalid or empty usage', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES });
    const { instance } = pricer({}, { modelRates: rates });
    const prices = await instance.price(
      onPlan([
        planRequest({ model: 'unknown-model' }),
        planRequest({ index: 2, error: 'stream reset' }),
        planRequest({ index: 3, uncachedInputTokens: -1 }),
        planRequest({ index: 4, outputTokens: 1.5 }),
        planRequest({ index: 5, uncachedInputTokens: 0, cachedInputTokens: 0, outputTokens: 0 }),
      ]),
    );
    expect(prices).toEqual(Array.from({ length: 5 }, () => ({ costUsd: null, costSource: null })));
  });

  it('prices authMode none at 0 with no source, before any rate is read', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES });
    const { instance } = pricer({}, { modelRates: rates });
    expect(await instance.price(onPlan([planRequest()], { authMode: 'none' }))).toEqual([
      { costUsd: 0, costSource: null },
    ]);
    expect(rates.calls).toHaveLength(0);
  });

  it('never asks for model rates on an api_key call, which keeps its route path', async () => {
    const rates = new FakeModelRates({ 'qwen/qwen3-8b': SOL_RATES });
    const { instance } = pricer(
      { [GEN('gen-1')]: [{ status: 200, body: { data: { total_cost: 0.0042 } } }] },
      {
        modelRates: rates,
      },
    );
    expect(await instance.price(input([request()]))).toEqual([
      { costUsd: 0.0042, costSource: 'charged' },
    ]);
    expect(rates.calls).toHaveLength(0);
  });

  it('takes the unchanged route path for a subscription request model rates cannot price', async () => {
    const rates = new FakeModelRates({});
    const { instance } = pricer(
      { [MODELS]: [{ status: 200, body: modelsBody }] },
      { modelRates: rates },
    );
    const prices = await instance.price(
      onPlan([request({ responseId: null })], { route: 'openrouter' }),
    );
    expect(prices[0]?.costSource).toBe('estimated');
    expect(prices[0]?.costUsd).toBeCloseTo(
      1000 * 0.000_000_1 + 9000 * 0.000_000_01 + 500 * 0.000_000_4,
    );
  });

  it('bounds the read by the request timeout and what is left of the budget', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': SOL_RATES });
    const { instance } = pricer(
      {},
      { modelRates: rates, limits: { requestTimeoutMs: 5000, budgetMs: 3000 } },
    );
    await instance.price(onPlan([planRequest()]));
    expect(rates.calls[0]?.timeoutMs).toBe(3000);
    const wider = pricer({}, { modelRates: rates, limits: { requestTimeoutMs: 1500 } });
    await wider.instance.price(onPlan([planRequest()]));
    expect(rates.calls[1]?.timeoutMs).toBe(1500);
  });

  it('logs one read_failed warning and falls through to the route path on a failed read', async () => {
    const rates = new FakeModelRates();
    rates.answer = () => Promise.resolve({ ok: false, reason: 'store_failed' });
    const { warn, logger } = fakeLogger();
    const { instance } = pricer({}, { modelRates: rates, logger });
    const prices = await instance.price(onPlan([planRequest(), planRequest({ index: 2 })]));
    expect(prices.map((p) => p.costUsd)).toEqual([null, null]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      {
        models: 1,
        reasonCode: 'store_failed',
        timeoutMs: 5000,
        durationMs: expect.any(Number) as number,
      },
      'pricing.model_rates.read_failed',
    );
  });

  it('late override read cannot price a call', async () => {
    let clock = 0;
    const rates = new FakeModelRates();
    // The answer arrives whole — after its bound.
    rates.answer = (call) => {
      clock += call.timeoutMs + 1;
      return Promise.resolve({ ok: true, byModel: frozenRates([['gpt-6.1-sol', SOL_RATES]]) });
    };
    const { warn, logger } = fakeLogger();
    const { instance } = pricer({}, { modelRates: rates, logger, now: () => clock });
    expect(await instance.price(onPlan([planRequest()]))).toEqual([
      { costUsd: null, costSource: null },
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reasonCode: 'timeout' }),
      'pricing.model_rates.read_failed',
    );
  });

  it('a read that throws is a failed read, never a failed step', async () => {
    const rates = new FakeModelRates();
    rates.answer = () => Promise.reject(new Error('boom'));
    const { warn, logger } = fakeLogger();
    const { instance } = pricer({}, { modelRates: rates, logger });
    expect(await instance.price(onPlan([planRequest()]))).toEqual([
      { costUsd: null, costSource: null },
    ]);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reasonCode: 'store_failed' }),
      'pricing.model_rates.read_failed',
    );
  });

  it('leaves unpriced, with a warning, one estimate outside the stored range', async () => {
    const rates = new FakeModelRates({ 'gpt-6.1-sol': { ...SOL_RATES, completion: 1000 } });
    const { warn, logger } = fakeLogger();
    const { instance } = pricer({}, { modelRates: rates, logger });
    const prices = await instance.price(
      onPlan([
        planRequest({ outputTokens: 10_000_000 }),
        planRequest({ index: 2, outputTokens: 1 }),
      ]),
    );
    expect(prices[0]).toEqual({ costUsd: null, costSource: null });
    expect(prices[1]?.costSource).toBe('estimated');
    expect(warn).toHaveBeenCalledWith(
      { requestIndex: 1, reasonCode: 'request_over_range' },
      'pricing.model_rates.out_of_range',
    );
  });

  it('aggregate overflow unprices every estimate', async () => {
    // Two 6,000 USD estimates, each in range; their 12,000 sum is not.
    const rates = new FakeModelRates({
      'gpt-6.1-sol': { prompt: 0, completion: 0.006, cacheRead: 0, request: 0 },
    });
    const { warn, logger } = fakeLogger();
    const { instance } = pricer({}, { modelRates: rates, logger });
    const big = { uncachedInputTokens: 0, cachedInputTokens: 0, outputTokens: 1_000_000 };
    const prices = await instance.price(
      onPlan([planRequest(big), planRequest({ index: 2, ...big })]),
    );
    expect(6000).toBeLessThan(MAX_STORED_USD);
    expect(prices).toEqual([
      { costUsd: null, costSource: null },
      { costUsd: null, costSource: null },
    ]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { reasonCode: 'aggregate_over_range', demoted: 2 },
      'pricing.model_rates.out_of_range',
    );
  });

  it('leaves a call priced by its route alone as it was, whatever its sum', async () => {
    const { instance } = pricer(
      {
        [GEN('gen-a')]: [{ status: 200, body: { data: { total_cost: 6000 } } }],
        [GEN('gen-b')]: [{ status: 200, body: { data: { total_cost: 6000 } } }],
      },
      { modelRates: new FakeModelRates({}) },
    );
    const prices = await instance.price(
      input([request({ responseId: 'gen-a' }), request({ index: 2, responseId: 'gen-b' })]),
    );
    expect(prices.map((p) => p.costUsd)).toEqual([6000, 6000]);
  });

  it('prices subscription requests by the route path alone when no model rates are wired', async () => {
    const { instance } = pricer({});
    expect(await instance.price(onPlan([planRequest()]))).toEqual([
      { costUsd: null, costSource: null },
    ]);
  });
});
