// CR-16 D2–D5 — `priceRun` keeps a subscription request's reported price (Grok's own
// `costUsdTicks`, read as estimated USD) and asks the pricer only for the rest, merging its answers
// back by original position. A missing, failing or aborted pricer keeps the reported prices and
// falls back on the total; api_key, none and null auth clear them on every path. No case here names
// a harness: eligibility is the auth mode and the request's own price fields.

import type { Logger } from 'pino';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { ModelRequest } from '../../../src/agent-execution/core/domain/agent.js';
import type { ProfileAuthMode } from '../../../src/agent-execution/core/domain/execution-profile.js';
import { priceRun } from '../../../src/agent-execution/infrastructure/agents/pricing/price-run.js';
import {
  type PriceRequestsInput,
  type RequestPrice,
  registerModelRequestPricer,
  resetModelRequestPricer,
} from '../../../src/models/core/ports/ModelRequestPricer.port.js';

interface LogLine {
  level: 'info' | 'warn';
  fields: Record<string, unknown>;
  event: string;
}

function recordingLog(): { log: Logger; lines: LogLine[] } {
  const lines: LogLine[] = [];
  const at =
    (level: LogLine['level']) =>
    (fields: Record<string, unknown>, event: string): void => {
      lines.push({ level, fields, event });
    };
  const log = { info: at('info'), warn: at('warn'), error: vi.fn(), debug: vi.fn() };
  return { log: log as unknown as Logger, lines };
}

function request(index: number, overrides: Partial<ModelRequest> = {}): ModelRequest {
  return {
    index,
    prompt: 1,
    provider: null,
    model: 'grok-4.6',
    answeredModel: null,
    responseId: null,
    stopReason: null,
    uncachedInputTokens: 100,
    cachedInputTokens: 0,
    outputTokens: 10,
    toolCalls: [],
    retries: 0,
    startedAt: null,
    firstTokenAt: null,
    endedAt: null,
    error: null,
    ...overrides,
  };
}

// 12 000 000 000 ticks at 10^10 per USD.
function reported(index: number, costUsd = 1.2): ModelRequest {
  return request(index, { costUsd, costSource: 'estimated' });
}

// A pricer whose answers are given per call; it records what it was asked.
function stubPricer(answer: (input: PriceRequestsInput) => Promise<RequestPrice[]>) {
  const asked: PriceRequestsInput[] = [];
  registerModelRequestPricer({
    price: (input) => {
      asked.push(input);
      return answer(input);
    },
  });
  return asked;
}

// The subscription-rate estimate: 0.05 USD per request asked about, by its position in the call.
function ratesPricer() {
  return stubPricer((input) =>
    Promise.resolve(
      input.requests.map((r) => ({ costUsd: r.index / 100, costSource: 'estimated' as const })),
    ),
  );
}

function run(
  requests: ModelRequest[] | undefined,
  authMode: ProfileAuthMode | null,
  extra: { harnessCost?: number | null; signal?: AbortSignal } = {},
) {
  const { log, lines } = recordingLog();
  const priced = priceRun({
    requests,
    harnessCost: extra.harnessCost ?? null,
    route: null,
    authMode,
    ...(extra.signal !== undefined && { signal: extra.signal }),
    log,
  });
  return { priced, lines };
}

afterEach(() => {
  resetModelRequestPricer();
});

describe('priceRun on subscription auth with reported prices', () => {
  it('sends only the unpriced subset and merges each answer back to its original position', async () => {
    const asked = ratesPricer();
    const batch = [reported(1), request(2), reported(3, 0.7), request(4)];

    const { priced, lines } = run(batch, 'subscription');
    const out = await priced;

    expect(asked).toHaveLength(1);
    expect(asked[0]?.requests.map((r) => r.index)).toEqual([2, 4]);
    expect(out?.requests.map((r) => [r.index, r.costUsd, r.costSource])).toEqual([
      [1, 1.2, 'estimated'],
      [2, 0.02, 'estimated'],
      [3, 0.7, 'estimated'],
      [4, 0.04, 'estimated'],
    ]);
    expect(out?.costUsd).toBe(1.96);
    const line = lines.find((l) => l.event === 'agent.requests.priced');
    expect(line?.fields).toMatchObject({ requests: 4, reported: 2, subset: 2, cleared: 0 });
  });

  it('keeps 1.2 USD whether the pricer has a grok-4.6 rate or none, and prices a zero-tick turn', async () => {
    // A pricer with no rate answers null for everything it is asked.
    stubPricer((input) =>
      Promise.resolve(input.requests.map(() => ({ costUsd: null, costSource: null }))),
    );
    const noRate = await run([reported(1), request(2)], 'subscription').priced;
    expect(noRate?.requests[0]).toMatchObject({ costUsd: 1.2, costSource: 'estimated' });
    expect(noRate?.requests[1]).toMatchObject({ costUsd: null });
    expect(noRate?.costUsd).toBeNull();

    ratesPricer();
    const withRate = await run([reported(1), request(2)], 'subscription').priced;
    expect(withRate?.requests[0]).toMatchObject({ costUsd: 1.2, costSource: 'estimated' });
    // The zero-tick turn carries no reported price and takes the pricer's estimate.
    expect(withRate?.requests[1]).toMatchObject({ costUsd: 0.02, costSource: 'estimated' });
    expect(withRate?.costUsd).toBe(1.22);
  });

  it('leaves a request with no answer unpriced and logs a short answer', async () => {
    stubPricer(() => Promise.resolve([{ costUsd: 0.5, costSource: 'estimated' }]));

    const { priced, lines } = run([reported(1), request(2), request(3)], 'subscription', {
      harnessCost: 3,
    });
    const out = await priced;

    expect(out?.requests.map((r) => r.costUsd)).toEqual([1.2, 0.5, null]);
    expect(out?.costUsd).toBe(3);
    expect(lines.find((l) => l.event === 'agent.requests.pricing_mismatch')).toEqual({
      level: 'warn',
      fields: { route: null, subset: 2, answers: 1 },
      event: 'agent.requests.pricing_mismatch',
    });
  });

  it('ignores extra answers and logs the mismatch', async () => {
    stubPricer(() =>
      Promise.resolve([
        { costUsd: 0.5, costSource: 'estimated' },
        { costUsd: 9, costSource: 'estimated' },
      ]),
    );

    const { priced, lines } = run([reported(1), request(2)], 'subscription');
    const out = await priced;

    expect(out?.requests.map((r) => r.costUsd)).toEqual([1.2, 0.5]);
    expect(out?.costUsd).toBe(1.7);
    expect(lines.find((l) => l.event === 'agent.requests.pricing_mismatch')?.fields).toMatchObject({
      subset: 1,
      answers: 2,
    });
  });

  it('never calls the pricer for an all-reported batch', async () => {
    const asked = ratesPricer();

    const { priced, lines } = run([reported(1), reported(2, 0.3)], 'subscription');
    const out = await priced;

    expect(asked).toEqual([]);
    expect(out?.requests.map((r) => r.costUsd)).toEqual([1.2, 0.3]);
    expect(out?.costUsd).toBe(1.5);
    expect(lines.find((l) => l.event === 'agent.requests.priced')?.fields).toMatchObject({
      reported: 2,
      subset: 0,
    });
  });

  it('keeps reported prices with no pricer wired, the rest unpriced, the total falling back', async () => {
    const out = await run([reported(1), request(2)], 'subscription', { harnessCost: 2.5 }).priced;
    expect(out?.requests.map((r) => r.costUsd)).toEqual([1.2, undefined]);
    expect(out?.costUsd).toBe(2.5);

    const allKept = await run([reported(1)], 'subscription').priced;
    expect(allKept).toEqual({ requests: [reported(1)], costUsd: 1.2 });
  });

  it('keeps reported prices when the pricer throws, logging the failure, the total null', async () => {
    stubPricer(() => Promise.reject(new Error('rates unreachable')));

    const { priced, lines } = run([reported(1), request(2)], 'subscription');
    const out = await priced;

    expect(out?.requests.map((r) => r.costUsd)).toEqual([1.2, undefined]);
    expect(out?.costUsd).toBeNull();
    expect(lines.map((l) => l.event)).toContain('agent.requests.pricing_failed');
  });

  it('keeps reported prices when the activity is aborted mid-pricing', async () => {
    const controller = new AbortController();
    stubPricer(
      (input) =>
        new Promise((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
        }),
    );

    const { priced } = run([reported(1), request(2)], 'subscription', {
      harnessCost: 4,
      signal: controller.signal,
    });
    controller.abort();
    const out = await priced;

    expect(out?.requests.map((r) => r.costUsd)).toEqual([1.2, undefined]);
    expect(out?.costUsd).toBe(4);
  });

  it('a request reported free, negative or not estimated is not kept', async () => {
    const asked = ratesPricer();
    const batch = [
      request(1, { costUsd: 0, costSource: 'estimated' }),
      request(2, { costUsd: -1, costSource: 'estimated' }),
      request(3, { costUsd: Number.NaN, costSource: 'estimated' }),
      request(4, { costUsd: 1, costSource: 'charged' }),
    ];

    const out = await run(batch, 'subscription').priced;

    expect(asked[0]?.requests.map((r) => r.index)).toEqual([1, 2, 3, 4]);
    expect(out?.requests.map((r) => r.costUsd)).toEqual([0.01, 0.02, 0.03, 0.04]);
  });
});

describe('priceRun keeps a sum the cost column cannot hold off the session total', () => {
  it('falls back to the harness figure, or null, and logs the rejection', async () => {
    const big = [reported(1, 6000), reported(2, 4000)];

    const withHarness = run(big, 'subscription', { harnessCost: 12 });
    const out = await withHarness.priced;
    expect(out?.requests.map((r) => r.costUsd)).toEqual([6000, 4000]);
    expect(out?.costUsd).toBe(12);
    expect(withHarness.lines.find((l) => l.event === 'agent.requests.total_out_of_range')).toEqual({
      level: 'warn',
      fields: { route: null, requests: 2, filed: 'harness' },
      event: 'agent.requests.total_out_of_range',
    });

    const withNone = run(big, 'subscription');
    expect((await withNone.priced)?.costUsd).toBeNull();
    expect(
      withNone.lines.find((l) => l.event === 'agent.requests.total_out_of_range')?.fields,
    ).toMatchObject({ filed: 'null' });
  });

  it('keeps a sum just below the bound', async () => {
    const out = await run([reported(1, 5000), reported(2, 4999.999_999_999_9)], 'subscription')
      .priced;
    expect(out?.costUsd).toBe(9999.999_999_999_9);
  });
});

describe('priceRun clears reported prices off api_key, none and null auth', () => {
  const modes: (ProfileAuthMode | null)[] = ['api_key', 'none', null];

  it.each(modes)('with a working pricer (%s), every request goes to it', async (mode) => {
    const asked = ratesPricer();

    const { priced, lines } = run([reported(1), request(2)], mode);
    const out = await priced;

    expect(asked[0]?.requests.map((r) => [r.index, r.costUsd ?? null])).toEqual([
      [1, null],
      [2, null],
    ]);
    expect(asked[0]?.authMode).toBe(mode);
    expect(out?.requests.map((r) => r.costUsd)).toEqual([0.01, 0.02]);
    expect(lines.find((l) => l.event === 'agent.requests.priced')?.fields).toMatchObject({
      reported: 0,
      subset: 2,
      cleared: 1,
    });
  });

  it.each(modes)('with no pricer (%s), the cleared list comes back', async (mode) => {
    const { priced, lines } = run([reported(1), request(2)], mode, { harnessCost: 0.9 });
    const out = await priced;

    expect(out?.requests.map((r) => [r.costUsd ?? null, r.costSource ?? null])).toEqual([
      [null, null],
      [null, null],
    ]);
    expect(out?.costUsd).toBe(0.9);
    expect(lines).toEqual([
      {
        level: 'info',
        fields: { route: null, authMode: mode, cleared: 1 },
        event: 'agent.requests.reported_cleared',
      },
    ]);
  });

  it.each(modes)('with a throwing pricer (%s), the cleared list comes back', async (mode) => {
    stubPricer(() => Promise.reject(new Error('down')));

    const { priced, lines } = run([reported(1)], mode);
    const out = await priced;

    expect(out).toEqual({
      requests: [request(1, { costUsd: null, costSource: null })],
      costUsd: null,
    });
    expect(lines.map((l) => l.event)).toEqual([
      'agent.requests.pricing_failed',
      'agent.requests.reported_cleared',
    ]);
  });
});

describe('priceRun with nothing reported behaves as before CR-16', () => {
  it('returns null with no pricer, no requests, or a failed pricer', async () => {
    expect(await run([request(1)], 'subscription').priced).toBeNull();
    expect(await run([], 'subscription').priced).toBeNull();
    expect(await run(undefined, 'subscription').priced).toBeNull();
    stubPricer(() => Promise.reject(new Error('down')));
    expect(await run([request(1)], 'api_key').priced).toBeNull();
  });

  it('prices every request by position and sums them', async () => {
    const asked = ratesPricer();

    const out = await run([request(1), request(2)], 'subscription', { harnessCost: 7 }).priced;

    expect(asked[0]?.requests.map((r) => r.index)).toEqual([1, 2]);
    expect(out).toEqual({
      requests: [
        request(1, { costUsd: 0.01, costSource: 'estimated' }),
        request(2, { costUsd: 0.02, costSource: 'estimated' }),
      ],
      costUsd: 0.03,
    });
  });

  it('logs only counts and routing on its lines, never request content', async () => {
    ratesPricer();
    const { priced, lines } = run([reported(1), request(2)], 'subscription');
    await priced;
    const allowed = new Set([
      'route',
      'authMode',
      'requests',
      'reported',
      'subset',
      'cleared',
      'answers',
      'charged',
      'estimated',
      'free',
      'unpriced',
      'costUsd',
      'durationMs',
      'filed',
    ]);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      for (const key of Object.keys(line.fields)) expect(allowed).toContain(key);
    }
  });
});
