// The `providers` readiness check (llm-provider-design D11, D14; implementation
// plan 4.3): it fails on what breaks a run on this box — a provider that does
// not answer, a keyed one with no key — lists what runs nothing here without
// failing, and stays inside the report's time budget however slow a provider is.

import { describe, expect, it, vi } from 'vitest';
import type { ProviderKind } from '../../../src/models/core/domain/providers/provider.js';
import type { DiscoveryTarget } from '../../../src/models/core/ports/ProviderDiscovery.port.js';
import type {
  IProviderProbe,
  ProbeResult,
} from '../../../src/models/core/ports/ProviderProbe.port.js';
import { CachingProviderProbe } from '../../../src/models/infrastructure/CachingProviderProbe.js';
import { HttpProviderDiscovery } from '../../../src/models/infrastructure/HttpProviderDiscovery.js';
import { ProvidersReadinessCheck } from '../../../src/platform/core/health/ProvidersReadinessCheck.js';
import { FakeProviderProbe } from '../../../src/shared/core/ports/__fakes__/FakeProviderProbe.js';
import {
  type FakeProvider,
  FakeProviderRegistry,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const SPLASH: FakeProvider = {
  id: 'splash',
  kind: 'openai_compatible',
  baseURL: 'http://mac01.test:11500/v1',
};
const OPENROUTER: FakeProvider = {
  id: 'openrouter',
  kind: 'openrouter',
  baseURL: 'https://openrouter.test/api/v1',
  keyed: true,
};

function checkOver(
  providers: readonly FakeProvider[],
  options: {
    probe?: IProviderProbe;
    keys?: readonly string[];
    env?: NodeJS.ProcessEnv;
    budgetMs?: number;
  } = {},
) {
  const probe = options.probe ?? new FakeProviderProbe();
  const keys = new Set(options.keys);
  return new ProvidersReadinessCheck({
    registry: new FakeProviderRegistry({ providers }),
    probe,
    discovery: { keySet: (id) => keys.has(id) },
    env: options.env ?? {},
    ...(options.budgetMs !== undefined && { budgetMs: options.budgetMs }),
  });
}

// A probe whose answers the test hands out, one at a time.
class HeldProbe implements IProviderProbe {
  readonly asked: string[] = [];
  private readonly waiting: ((answer: ProbeResult) => void)[] = [];

  probe(provider: DiscoveryTarget): Promise<ProbeResult> {
    this.asked.push(provider.id);
    return new Promise((resolve) => {
      this.waiting.push(resolve);
    });
  }

  answerAll(answer: ProbeResult): void {
    for (const resolve of this.waiting.splice(0)) resolve(answer);
  }
}

describe('ProvidersReadinessCheck', () => {
  it('is the non-blocking `providers` check: one provider down never refuses work', () => {
    const check = checkOver([]);
    expect(check.id).toBe('providers');
    expect(check.blocking).toBe(false);
  });

  it('passes when every provider answers and every keyed one has its key, listing each', async () => {
    const outcome = await checkOver([SPLASH, OPENROUTER], { keys: ['openrouter'] }).run();
    expect(outcome).toEqual({
      passed: true,
      detail: 'openrouter: reachable; splash: reachable',
    });
  });

  it('fails on a provider that does not answer, naming its class and why, first', async () => {
    const probe = new FakeProviderProbe();
    probe.answers.set('splash', {
      ok: false,
      reason: 'GET http://mac01.test:11500/v1/models failed: fetch failed (connect ECONNREFUSED)',
      errorClass: 'unreachable',
    });
    const outcome = await checkOver([OPENROUTER, SPLASH], { probe, keys: ['openrouter'] }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      'splash: unreachable — GET http://mac01.test:11500/v1/models failed: fetch failed (connect ECONNREFUSED); ' +
        'openrouter: reachable',
    );
    expect(outcome.fix).toEqual({ label: 'Providers', href: '/providers' });
  });

  it('fails on a keyed provider whose key this box lacks, without probing it', async () => {
    const probe = new FakeProviderProbe();
    const outcome = await checkOver([OPENROUTER], { probe }).run();
    expect(outcome.passed).toBe(false);
    expect(outcome.detail).toBe(
      'openrouter: keyed, but ROGO_PROVIDER_OPENROUTER_KEY is not set on this box',
    );
    expect(probe.asked).toEqual([]);
  });

  it('lists a provider with no URL here without failing or probing it, and leaves a disabled one out', async () => {
    const probe = new FakeProviderProbe();
    const outcome = await checkOver(
      [
        { id: 'vllm', kind: 'openai_compatible', baseURL: null, keyed: true },
        { ...SPLASH, disabled: true },
      ],
      { probe },
    ).run();
    expect(outcome).toEqual({
      passed: true,
      detail: 'vllm: no URL on this box — set it on the Providers page',
    });
    expect(probe.asked).toEqual([]);
  });

  it('lists an env URL that no provider row has (D14), without failing', async () => {
    const outcome = await checkOver([SPLASH], {
      env: {
        ROGO_PROVIDER_SPLASH_URL: 'http://mac01.test:11500/v1',
        ROGO_PROVIDER_OLLAMA_URL: 'http://ml01.test:11434/v1',
        ROGO_PROVIDER_EMPTY_URL: '',
      },
    }).run();
    expect(outcome).toEqual({
      passed: true,
      detail:
        "splash: reachable; ROGO_PROVIDER_OLLAMA_URL is unused: no provider row has id 'ollama'",
    });
  });

  it('names a malformed env URL', async () => {
    const outcome = await checkOver([], { env: { ROGO_PROVIDER_ML01_URL: 'ml01:11434' } }).run();
    expect(outcome).toEqual({
      passed: true,
      detail: "ROGO_PROVIDER_ML01_URL='ml01:11434' is not an http(s) URL.",
    });
  });

  it('says so when there are no provider rows at all', async () => {
    expect(await checkOver([]).run()).toEqual({ passed: true, detail: 'no provider rows' });
  });

  describe('within its time budget', () => {
    it('probes in parallel, and a provider that has not answered in time is a timeout', async () => {
      const probe = new HeldProbe();
      const check = checkOver([SPLASH, OPENROUTER], { probe, keys: ['openrouter'], budgetMs: 20 });
      const started = Date.now();
      const outcome = await check.run();
      expect(Date.now() - started).toBeLessThan(500);
      expect(probe.asked.toSorted((a, b) => a.localeCompare(b))).toEqual(['openrouter', 'splash']);
      expect(outcome.passed).toBe(false);
      expect(outcome.detail).toBe(
        'openrouter: timeout — no answer within 0.02 s; splash: timeout — no answer within 0.02 s',
      );
    });

    it('joins a probe still running instead of starting another, and reads its answer once it is in', async () => {
      const probe = new HeldProbe();
      const check = checkOver([SPLASH], { probe, budgetMs: 20 });
      await check.run();
      await check.run();
      expect(probe.asked).toEqual(['splash']);
      probe.answerAll({ ok: true });
      expect(await check.run()).toEqual({ passed: true, detail: 'splash: reachable' });
    });

    it('reports the last answer while a later probe is still out', async () => {
      const probe = new HeldProbe();
      const check = checkOver([SPLASH], { probe, budgetMs: 200 });
      const first = check.run();
      await vi.waitFor(
        () => {
          expect(probe.asked).toHaveLength(1);
        },
        { interval: 1 },
      );
      probe.answerAll({ ok: true });
      expect(await first).toEqual({ passed: true, detail: 'splash: reachable' });
      // The next probe hangs: the check says what it last heard, not a timeout.
      expect(await check.run()).toEqual({ passed: true, detail: 'splash: reachable' });
      expect(probe.asked).toEqual(['splash', 'splash']);
    });

    it('reports a probe that throws as a failure rather than throwing', async () => {
      const probe: IProviderProbe = { probe: () => Promise.reject(new Error('boom')) };
      const outcome = await checkOver([SPLASH], { probe }).run();
      expect(outcome).toMatchObject({ passed: false, detail: 'splash: unknown — boom' });
    });
  });
});

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

// Moved from the jev 0.7 providers baseline: each kind's row on its default wire, with its key,
// through the real probe and discovery — the URL its probe asks and what a failure reads as.
describe('the providers readiness check through the real probe, per kind', () => {
  const PROBED: readonly [ProviderKind, string, string][] = [
    ['openai_compatible', 'https://p.test/v1', 'https://p.test/v1/models'],
    ['openrouter', 'https://or.test/api/v1', 'https://or.test/api/v1/models'],
    [
      'alibaba',
      'https://dashscope.test/compatible-mode/v1',
      'https://dashscope.test/compatible-mode/v1/models',
    ],
    ['ollama', 'https://ollama.test:11434/v1', 'https://ollama.test:11434/api/version'],
  ];

  function checkAnswering(kind: ProviderKind, baseURL: string, answer: () => Response) {
    const asked: string[] = [];
    const env = { [`ROGO_PROVIDER_${kind.toUpperCase()}_KEY`]: 'sk' };
    const discovery = new HttpProviderDiscovery({
      env,
      fetch: (input) => {
        asked.push(urlOf(input));
        return Promise.resolve(answer());
      },
    });
    const check = new ProvidersReadinessCheck({
      registry: new FakeProviderRegistry({ providers: [{ id: kind, kind, baseURL, keyed: true }] }),
      probe: new CachingProviderProbe(discovery),
      discovery,
      env: {},
    });
    return { check, asked };
  }

  it.each(PROBED)('%s: healthy is reachable', async (kind, baseURL, probed) => {
    const answer = () =>
      Response.json(kind === 'ollama' ? { version: '0.35.0' } : { data: [{ id: 'm' }] });
    const { check, asked } = checkAnswering(kind, baseURL, answer);
    expect(await check.run()).toEqual({ passed: true, detail: `${kind}: reachable` });
    expect(asked).toEqual([probed]);
  });

  it.each(
    PROBED,
  )('%s: a failing answer is its class and the call that failed', async (kind, baseURL, probed) => {
    const { check } = checkAnswering(
      kind,
      baseURL,
      () => new Response('upstream down', { status: 503 }),
    );
    expect(await check.run()).toEqual({
      passed: false,
      detail: `${kind}: server_error — GET ${probed} answered 503: upstream down`,
      fix: { label: 'Providers', href: '/providers' },
    });
  });
});
