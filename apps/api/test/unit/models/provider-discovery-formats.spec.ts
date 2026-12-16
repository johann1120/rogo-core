// Discovery and the probe per wire and kind (llm-provider-design D1, D11;
// implementation plan 6.2, 6.3): an Anthropic Messages URL is the host root, so
// its list is `/v1/models` with the key in `x-api-key`; an Ollama provider's
// window is each model's `num_ctx` from `/api/show`, and it answers on
// `/api/version`.

import { describe, expect, it, vi } from 'vitest';

import type { ProviderKind, Wire } from '../../../src/models/core/domain/providers/provider.js';
import type { DiscoveryTarget } from '../../../src/models/core/ports/ProviderDiscovery.port.js';
import { HttpProviderDiscovery } from '../../../src/models/infrastructure/HttpProviderDiscovery.js';
import { numCtxOf, ollamaRoot } from '../../../src/models/infrastructure/ollama.js';

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

// A fetch that answers by URL and request body, keeping each call.
function recorder(answer: (url: string, body: unknown) => unknown) {
  return vi.fn<typeof globalThis.fetch>((input, init) => {
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
    return Promise.resolve(Response.json(answer(urlOf(input), body)));
  });
}

describe('Anthropic Messages', () => {
  it('lists /v1/models on the host root, with the key in x-api-key', async () => {
    const fetch = recorder(() => ({ data: [{ id: 'qwen' }] }));
    const discovery = new HttpProviderDiscovery({
      env: { ROGO_PROVIDER_MSG_KEY: 'sk-m' },
      fetch,
    });
    const models = await discovery.models({
      id: 'msg',
      keyed: true,
      kind: 'openai_compatible',
      wire: 'anthropic_messages',
      baseURL: 'https://splash.test/',
    });
    expect(models.map((m) => m.servedName)).toEqual(['qwen']);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://splash.test/v1/models');
    expect(init?.headers).toMatchObject({ 'x-api-key': 'sk-m', 'anthropic-version': '2023-06-01' });
    expect(init?.headers).not.toHaveProperty('authorization');
  });
});

describe('Ollama', () => {
  const OLLAMA = {
    id: 'ollama_live',
    keyed: false,
    kind: 'ollama',
    wire: 'chat_completions',
    baseURL: 'https://ollama.test:11434/v1',
  } as const;

  it("reads each model's window from /api/show's num_ctx, null when it sets none", async () => {
    const fetch = recorder((url, body) =>
      url.endsWith('/v1/models')
        ? { data: [{ id: 'rogo-live-qwen3:latest' }, { id: 'qwen3:0.6b' }] }
        : {
            parameters:
              (body as { model: string }).model === 'qwen3:0.6b'
                ? 'temperature                    0.6\ntop_k                          20'
                : 'num_ctx                        16384\ntemperature                    0.6',
            model_info: { 'qwen3.context_length': 40_960 },
          },
    );
    const models = await new HttpProviderDiscovery({ env: {}, fetch }).models(OLLAMA);
    expect(models.map((m) => [m.servedName, m.contextWindow])).toEqual([
      ['rogo-live-qwen3:latest', 16_384],
      ['qwen3:0.6b', null],
    ]);
    const shows = fetch.mock.calls.filter(([url]) => urlOf(url).endsWith('/api/show'));
    expect(shows.map(([url, init]) => [url, init?.method])).toEqual([
      ['https://ollama.test:11434/api/show', 'POST'],
      ['https://ollama.test:11434/api/show', 'POST'],
    ]);
  });

  it('answers on its own /api/version, not the model list', async () => {
    const fetch = recorder(() => ({ version: '0.35.0' }));
    await new HttpProviderDiscovery({ env: {}, fetch }).answers(OLLAMA);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://ollama.test:11434/api/version']);
  });

  it('finds the host root and num_ctx', () => {
    expect(ollamaRoot('https://h:11434/v1/')).toBe('https://h:11434');
    expect(ollamaRoot('https://h:11434')).toBe('https://h:11434');
    expect(numCtxOf('stop "<|im_end|>"\nnum_ctx   8192')).toBe(8192);
    expect(numCtxOf(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// What is asked, per kind and wire (moved from the jev 0.7 providers baseline)
// ---------------------------------------------------------------------------

const KEY = { ROGO_PROVIDER_P_KEY: 'sk-p' };

interface Asked {
  readonly method: string;
  readonly url: string;
  readonly headers: unknown;
  readonly body: unknown;
}

// A provider that answers every call: a model list, Ollama's version and show.
function discoveryOver(env: NodeJS.ProcessEnv) {
  const asked: Asked[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((input, init) => {
    const url = urlOf(input);
    asked.push({
      method: init?.method ?? 'GET',
      url,
      headers: init?.headers,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    });
    if (url.endsWith('/api/version')) return Promise.resolve(Response.json({ version: '0.35.0' }));
    if (url.endsWith('/api/show')) {
      return Promise.resolve(Response.json({ parameters: 'num_ctx                        8192' }));
    }
    return Promise.resolve(
      Response.json({
        data: [{ id: 'm', name: 'M', context_length: 4096, supported_parameters: ['seed'] }],
      }),
    );
  });
  return { discovery: new HttpProviderDiscovery({ env, fetch }), asked };
}

// Per kind × built wire: the provider's URL, and what `answers` (the probe) and `models` ask.
interface DiscoveryCase {
  readonly kind: ProviderKind;
  readonly wire: Wire;
  readonly baseURL: string;
  readonly probe: string;
  readonly models: readonly (readonly [string, string])[];
  readonly keyHeaders: Record<string, string>;
  readonly window: number;
}

const DISCOVERY: readonly DiscoveryCase[] = [
  {
    kind: 'openai_compatible',
    wire: 'chat_completions',
    baseURL: 'https://p.test/v1/',
    probe: 'https://p.test/v1/models',
    models: [['GET', 'https://p.test/v1/models']],
    keyHeaders: { authorization: 'Bearer sk-p' },
    window: 4096,
  },
  {
    kind: 'openai_compatible',
    wire: 'responses',
    baseURL: 'https://p.test/v1',
    probe: 'https://p.test/v1/models',
    models: [['GET', 'https://p.test/v1/models']],
    keyHeaders: { authorization: 'Bearer sk-p' },
    window: 4096,
  },
  {
    kind: 'openai_compatible',
    wire: 'anthropic_messages',
    baseURL: 'https://p.test/',
    probe: 'https://p.test/v1/models',
    models: [['GET', 'https://p.test/v1/models']],
    keyHeaders: { 'x-api-key': 'sk-p' },
    window: 4096,
  },
  {
    kind: 'openrouter',
    wire: 'chat_completions',
    baseURL: 'https://openrouter.test/api/v1',
    probe: 'https://openrouter.test/api/v1/models',
    models: [['GET', 'https://openrouter.test/api/v1/models']],
    keyHeaders: { authorization: 'Bearer sk-p' },
    window: 4096,
  },
  {
    kind: 'alibaba',
    wire: 'chat_completions',
    baseURL: 'https://dashscope.test/compatible-mode/v1',
    probe: 'https://dashscope.test/compatible-mode/v1/models',
    models: [['GET', 'https://dashscope.test/compatible-mode/v1/models']],
    keyHeaders: { authorization: 'Bearer sk-p' },
    window: 4096,
  },
  {
    kind: 'ollama',
    wire: 'chat_completions',
    baseURL: 'https://ollama.test:11434/v1/',
    probe: 'https://ollama.test:11434/api/version',
    models: [
      ['GET', 'https://ollama.test:11434/v1/models'],
      ['POST', 'https://ollama.test:11434/api/show'],
    ],
    keyHeaders: { authorization: 'Bearer sk-p' },
    // Ollama's window is its `num_ctx`, not the list's context_length.
    window: 8192,
  },
];

function targetOf(c: DiscoveryCase, keyed: boolean): DiscoveryTarget {
  return { id: 'p', keyed, kind: c.kind, wire: c.wire, baseURL: c.baseURL };
}

// What every call of a case carries besides the key: JSON asked for; the Anthropic version on
// Anthropic Messages; the content type on a call with a body.
function baseHeaders(c: DiscoveryCase, withBody: boolean): Record<string, string> {
  return {
    accept: 'application/json',
    ...(c.wire === 'anthropic_messages' && { 'anthropic-version': '2023-06-01' }),
    ...(withBody && { 'content-type': 'application/json' }),
  };
}

describe('discovery per kind and wire', () => {
  it.each(DISCOVERY)('$kind on $wire is probed with GET $probe', async (c) => {
    const { discovery, asked } = discoveryOver(KEY);
    await discovery.answers(targetOf(c, true));
    expect(asked).toEqual([
      {
        method: 'GET',
        url: c.probe,
        headers: { ...baseHeaders(c, false), ...c.keyHeaders },
        body: undefined,
      },
    ]);
  });

  it.each(DISCOVERY)('$kind on $wire lists its models', async (c) => {
    const { discovery, asked } = discoveryOver(KEY);
    const models = await discovery.models(targetOf(c, true));
    expect(asked.map((call) => [call.method, call.url])).toEqual(c.models);
    for (const call of asked) {
      const withBody = call.method === 'POST';
      expect(call.headers).toEqual({ ...baseHeaders(c, withBody), ...c.keyHeaders });
      expect(call.body).toEqual(withBody ? { model: 'm' } : undefined);
    }
    expect(models).toEqual([
      { servedName: 'm', name: 'M', contextWindow: c.window, supportedParameters: ['seed'] },
    ]);
  });

  it.each(
    DISCOVERY,
  )('$kind on $wire sends no key when it takes none or the box lacks it', async (c) => {
    const notKeyed = discoveryOver(KEY);
    await notKeyed.discovery.answers(targetOf(c, false));
    const noKey = discoveryOver({});
    await noKey.discovery.answers(targetOf(c, true));
    for (const call of [...notKeyed.asked, ...noKey.asked]) {
      expect(call.headers).toEqual(baseHeaders(c, false));
    }
  });

  it('says whether the box holds a key, by the id-derived name, non-empty', () => {
    const { discovery } = discoveryOver({ ROGO_PROVIDER_P_KEY: 'sk', ROGO_PROVIDER_EMPTY_KEY: '' });
    expect(discovery.keySet('p')).toBe(true);
    expect(discovery.keySet('empty')).toBe(false);
    expect(discovery.keySet('other')).toBe(false);
  });
});
