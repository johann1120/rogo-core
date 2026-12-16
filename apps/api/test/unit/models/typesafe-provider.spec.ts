// The `typesafe` provider kind and the `system_one` wire (_plans/jev/jev-pilots-implementation.md
// 2.1, 2.6): a decision model's provider, declared with no format; its key a bearer header no
// setting may replace; Ask's text consumer refusing it; discovery reading TypeSafe's own model
// list; and the `providers` readiness check on its rows — a keyed row with a URL and its key is
// healthy, a row with no URL is listed and never a failing line.

import { describe, expect, it, vi } from 'vitest';
import { kindFormat, providerKind } from '../../../src/models/core/domain/providers/kinds.js';
import { keyHeaderReason } from '../../../src/models/core/domain/providers/settings.js';
import { CachingProviderProbe } from '../../../src/models/infrastructure/CachingProviderProbe.js';
import { HttpProviderDiscovery } from '../../../src/models/infrastructure/HttpProviderDiscovery.js';
import { ProviderCompletion } from '../../../src/models/infrastructure/providers/ProviderCompletion.js';
import { ProvidersReadinessCheck } from '../../../src/platform/core/health/ProvidersReadinessCheck.js';
import { FakeProviderRegistry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

const URL_V1 = 'https://api.typesafe.ai/v1';
const KEY = { ROGO_PROVIDER_TYPESAFE_KEY: 'ts-key' };

const TYPESAFE = {
  id: 'typesafe',
  kind: 'typesafe' as const,
  baseURL: URL_V1,
  wire: 'system_one' as const,
  keyed: true,
};
const JEV = {
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
};

// TypeSafe's `GET /v1/models` (https://docs.typesafe.ai/models).
const MODELS = {
  models: [
    { name: 'jev-1.13.0', description: 'Jev 1.13', release_date: '2026-09-01' },
    { name: 'jev-latest', description: 'The latest stable release', release_date: '2026-09-01' },
  ],
};

function urlOf(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

describe('the typesafe kind', () => {
  it('speaks System One only, builds no format, takes no account and publishes nothing', () => {
    const declared = providerKind('typesafe');
    expect({
      displayName: declared.displayName,
      defaultWire: declared.defaultWire,
      presets: declared.presets,
      accountFields: declared.accountFields,
      formats: declared.formats,
      publishesSupported: declared.publishesSupported,
      modelList: declared.modelList,
    }).toEqual({
      displayName: 'TypeSafe',
      defaultWire: 'system_one',
      presets: false,
      accountFields: [],
      formats: {},
      publishesSupported: false,
      modelList: 'models',
    });
    expect(declared.accountHeaders({ workspace: 'ws' })).toEqual({});
    for (const wire of [
      'chat_completions',
      'responses',
      'anthropic_messages',
      'system_one',
    ] as const) {
      expect(kindFormat('typesafe', wire)).toBeNull();
    }
    // Every kind before it lists its models the OpenAI way.
    for (const kind of ['openai_compatible', 'openrouter', 'alibaba', 'ollama'] as const) {
      expect(providerKind(kind).modelList).toBe('data');
    }
  });

  it('carries its key in a bearer header no setting may replace', () => {
    expect(keyHeaderReason(['system_one'], { Authorization: 'x' }, 'Provider typesafe')).toBe(
      "Provider typesafe: 'Authorization' carries the provider's key on the 'system_one' format; it cannot be a header setting.",
    );
    expect(keyHeaderReason(['system_one'], { 'X-Title': 'rogo' }, 'Provider typesafe')).toBeNull();
  });
});

describe('Ask on a System One model', () => {
  it('is refused before anything is sent', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const completion = new ProviderCompletion({
      registry: new FakeProviderRegistry({ providers: [TYPESAFE], entries: [JEV] }),
      env: KEY,
      fetch,
    });
    await expect(
      completion.complete({
        route: 'typesafe',
        model: 'jev-1.13.0',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toThrow(
      "Model 'typesafe/jev-1.13.0' speaks System One, a decision model's typed API: it answers decide(), not a text request.",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
});

function discoveryAnswering(answer: () => Response) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const discovery = new HttpProviderDiscovery({
    env: KEY,
    fetch: (input, init) => {
      asked.push({ url: urlOf(input), headers: init?.headers as Record<string, string> });
      return Promise.resolve(answer());
    },
  });
  return { discovery, asked };
}

describe('discovery on TypeSafe', () => {
  it('lists `{ models: [{ name }] }` from <url>/models, with the bearer key', async () => {
    const { discovery, asked } = discoveryAnswering(() => Response.json(MODELS));
    expect(await discovery.models(TYPESAFE)).toEqual([
      { servedName: 'jev-1.13.0', name: null, contextWindow: null, supportedParameters: null },
      { servedName: 'jev-latest', name: null, contextWindow: null, supportedParameters: null },
    ]);
    expect(asked).toEqual([
      {
        url: 'https://api.typesafe.ai/v1/models',
        headers: { accept: 'application/json', authorization: 'Bearer ts-key' },
      },
    ]);
  });

  it('refuses an OpenAI-style list from a TypeSafe provider', async () => {
    const { discovery } = discoveryAnswering(() => Response.json({ data: [{ id: 'jev-1.13.0' }] }));
    await expect(discovery.models(TYPESAFE)).rejects.toThrow(
      'GET https://api.typesafe.ai/v1/models did not answer with a { models: [...] } model list.',
    );
  });
});

function check(row: { baseURL: string | null }, env: NodeJS.ProcessEnv, answer: () => Response) {
  const asked: string[] = [];
  const discovery = new HttpProviderDiscovery({
    env,
    fetch: (input) => {
      asked.push(urlOf(input));
      return Promise.resolve(answer());
    },
  });
  const readiness = new ProvidersReadinessCheck({
    registry: new FakeProviderRegistry({ providers: [{ ...TYPESAFE, ...row }], entries: [JEV] }),
    probe: new CachingProviderProbe(discovery),
    discovery,
    env: {},
  });
  return { readiness, asked };
}

describe('the providers readiness check on a typesafe row', () => {
  it('with a URL and its key: probed at /v1/models, and healthy', async () => {
    const { readiness, asked } = check({ baseURL: URL_V1 }, KEY, () => Response.json(MODELS));
    expect(await readiness.run()).toEqual({ passed: true, detail: 'typesafe: reachable' });
    expect(asked).toEqual(['https://api.typesafe.ai/v1/models']);
  });

  it('with no URL on this box (as seeded): listed, not failing, never probed', async () => {
    const { readiness, asked } = check({ baseURL: null }, {}, () => Response.json(MODELS));
    const outcome = await readiness.run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toMatch(/^typesafe: /);
    expect(asked).toEqual([]);
  });
});
