// The boot's preset sync (`prisma/seed-presets.ts`; design D8, R42; implementation plan 3.2):
// each seeded preset entry read against OpenRouter's designated version and written only when it
// differs; skipped without a key or a URL; a failure logged and never thrown. OpenRouter's real
// adapter over a stubbed fetch: nothing reaches OpenRouter.

import { describe, expect, it } from 'vitest';

import { SEED_MODEL_ENTRIES } from '../../../prisma/seed-agents.js';
import { type SeededPreset, syncSeededPresets } from '../../../prisma/seed-presets.js';
import type { IProviderPresets } from '../../../src/models/core/ports/ProviderPresets.port.js';
import { OpenRouterPresets } from '../../../src/models/infrastructure/providers/openrouter/presets.js';

const URL_HERE = 'https://openrouter.ai/api/v1';
const KEY = { ROGO_PROVIDER_OPENROUTER_KEY: 'sk-or-inference' };

// The seeded preset entries, on the seeded OpenRouter provider with a URL on this box.
const SEEDED: SeededPreset[] = SEED_MODEL_ENTRIES.flatMap((entry) =>
  entry.preset === null
    ? []
    : [
        {
          entryId: entry.id,
          provider: { id: 'openrouter', kind: 'openrouter', keyed: true, baseURL: URL_HERE },
          preset: entry.preset,
        },
      ],
);

// The designated versions on OpenRouter: the DeepSeek preset as its GET answered on
// 2026-10-02 (implementation plan, Phase 3 findings); the Qwen preset as version 2,
// which added the recommended sampling (`_docs/model-settings.md`).
const ON_OPENROUTER = new Map<string, Record<string, unknown>>([
  [
    'rogo-qwen3-8-flash',
    {
      temperature: 1,
      top_p: 0.95,
      top_k: 20,
      model: 'qwen/qwen3.8-flash',
      models: ['qwen/qwen3.8-flash', 'qwen/qwen3-coder-next', 'qwen/qwen3.8-27b'],
    },
  ],
  [
    'rogo-deepseek-v4-flash',
    {
      model: 'deepseek/deepseek-v4-flash-0731',
      models: [
        'deepseek/deepseek-v4-flash-0731',
        'deepseek/deepseek-v4-flash',
        'deepseek/deepseek-v3.2',
      ],
    },
  ],
]);

interface Call {
  method: string;
  url: string;
  body: unknown;
}

function urlOf(input: string | URL | Request): string {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}

// OpenRouter as a stub: GET answers `held` per slug (none: 404); POST answers version 2.
function openRouter(held: ReadonlyMap<string, Record<string, unknown>>, failWith?: Response) {
  const calls: Call[] = [];
  const fetchStub: typeof fetch = (input, init) => {
    const url = urlOf(input);
    const method = init?.method ?? 'GET';
    calls.push({
      method,
      url,
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
    });
    if (failWith !== undefined) return Promise.resolve(failWith.clone());
    const slug = /\/presets\/([^/]+)/.exec(url)?.[1] ?? '';
    if (method === 'POST') {
      return Promise.resolve(
        Response.json({
          data: { designated_version: { id: `${slug}-v2`, version: 2, config: {} } },
        }),
      );
    }
    const config = held.get(slug);
    if (config === undefined) return Promise.resolve(new Response('', { status: 404 }));
    return Promise.resolve(
      Response.json({
        data: { designated_version: { id: `${slug}-v1`, version: 1, config, system_prompt: null } },
      }),
    );
  };
  return { calls, fetch: fetchStub };
}

function logger() {
  const lines: string[] = [];
  return {
    lines,
    log: {
      info: (line: string) => lines.push(`info ${line}`),
      warn: (line: string) => lines.push(`warn ${line}`),
    },
  };
}

function presetsWith(fetchStub: typeof fetch, env: NodeJS.ProcessEnv = KEY) {
  const presets: IProviderPresets = new OpenRouterPresets({ env, fetch: fetchStub });
  return (kind: string) => (kind === 'openrouter' ? presets : undefined);
}

describe('syncSeededPresets', () => {
  it('writes nothing when OpenRouter already runs every seeded preset', async () => {
    const stub = openRouter(ON_OPENROUTER);
    const { lines, log } = logger();
    const results = await syncSeededPresets(SEEDED, presetsWith(stub.fetch), log);
    expect(results.map((r) => [r.slug, r.outcome])).toEqual([
      ['rogo-qwen3-8-flash', 'unchanged'],
      ['rogo-deepseek-v4-flash', 'unchanged'],
    ]);
    expect(stub.calls.map((call) => call.method)).toEqual(['GET', 'GET']);
    expect(lines).toEqual([]);
  });

  it('writes the entry’s preset when OpenRouter’s differs or is missing, and says so', async () => {
    const held = new Map(ON_OPENROUTER);
    held.set('rogo-qwen3-8-flash', { model: 'qwen/qwen3.8-27b', models: ['qwen/qwen3.8-27b'] });
    held.delete('rogo-deepseek-v4-flash');
    const stub = openRouter(held);
    const { lines, log } = logger();
    const results = await syncSeededPresets(SEEDED, presetsWith(stub.fetch), log);
    expect(results).toEqual([
      {
        entryId: SEEDED[0]?.entryId,
        slug: 'rogo-qwen3-8-flash',
        outcome: 'written',
        versionId: 'rogo-qwen3-8-flash-v2',
      },
      {
        entryId: SEEDED[1]?.entryId,
        slug: 'rogo-deepseek-v4-flash',
        outcome: 'written',
        versionId: 'rogo-deepseek-v4-flash-v2',
      },
    ]);
    expect(stub.calls.find((call) => call.method === 'POST')).toEqual({
      method: 'POST',
      url: `${URL_HERE}/presets/rogo-qwen3-8-flash/chat/completions`,
      body: {
        ...ON_OPENROUTER.get('rogo-qwen3-8-flash'),
        messages: [{ role: 'user', content: 'Preset written by Rogo.' }],
      },
    });
    expect(lines).toEqual([
      "info   presets: 'rogo-qwen3-8-flash' written to provider 'openrouter' (version rogo-qwen3-8-flash-v2)",
      "info   presets: 'rogo-deepseek-v4-flash' written to provider 'openrouter' (version rogo-deepseek-v4-flash-v2)",
    ]);
  });

  it('skips silently, asking nothing, without a key, a URL, a keyed provider or presets', async () => {
    const stub = openRouter(new Map());
    const { lines, log } = logger();
    const [first] = SEEDED;
    if (first === undefined) throw new Error('no seeded preset');
    const cases: { seeded: SeededPreset; env: NodeJS.ProcessEnv }[] = [
      { seeded: first, env: {} },
      { seeded: first, env: { ROGO_PROVIDER_OPENROUTER_KEY: '' } },
      { seeded: { ...first, provider: { ...first.provider, baseURL: null } }, env: KEY },
      { seeded: { ...first, provider: { ...first.provider, keyed: false } }, env: KEY },
      {
        seeded: { ...first, provider: { ...first.provider, kind: 'openai_compatible' } },
        env: KEY,
      },
    ];
    for (const { seeded, env } of cases) {
      const [result] = await syncSeededPresets([seeded], presetsWith(stub.fetch, env), log);
      expect(result?.outcome).toBe('skipped');
    }
    expect(stub.calls).toEqual([]);
    expect(lines).toEqual([]);
  });

  it('logs a failure and goes on to the next preset, never throwing', async () => {
    const stub = openRouter(ON_OPENROUTER, new Response('{"error":"down"}', { status: 503 }));
    const { lines, log } = logger();
    const results = await syncSeededPresets(SEEDED, presetsWith(stub.fetch), log);
    expect(results.map((r) => r.outcome)).toEqual(['failed', 'failed']);
    expect(lines[0]).toBe(
      "warn   presets: 'rogo-qwen3-8-flash' on provider 'openrouter' not synced: GET " +
        `${URL_HERE}/presets/rogo-qwen3-8-flash answered 503: {"error":"down"}`,
    );
    expect(lines.join('\n')).not.toContain('sk-or-inference');
  });
});
