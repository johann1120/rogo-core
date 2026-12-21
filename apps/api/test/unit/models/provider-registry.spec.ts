// Providers and model entries as rows, and the route a run takes from them
// (_plans/llm-provider-design/design.md, D2, D3, D14; implementation plan 1a.1).

import type { PrismaClient } from '@prisma/client';
import { entrySettingsSchema, providerSettingsSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  SEED_AGENTS,
  SEED_MODEL_ENTRIES,
  SEED_PROVIDERS,
  seedAgentFields,
} from '../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import { mapAgentToConfig } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { executionProfile } from '../../../src/agent-execution/core/domain/profile-catalog.js';
import {
  formatLevels,
  kindFormat,
  providerKind,
} from '../../../src/models/core/domain/providers/kinds.js';
import {
  envProviderUrls,
  type ModelEntryRecord,
  modelRefOf,
  PROVIDER_ID,
  type ProviderKind,
  type ProviderRecord,
  presetServedName,
  providerKeyEnv,
  providerKeyEnvsIn,
  splitModelRef,
  type Wire,
} from '../../../src/models/core/domain/providers/provider.js';
import {
  ProviderRouteError,
  resolveModelRoute,
} from '../../../src/models/core/domain/providers/route.js';
import { keyHeaderReason } from '../../../src/models/core/domain/providers/settings.js';
import { PrismaProviderRegistry } from '../../../src/models/infrastructure/data/prisma/PrismaProviderRegistry.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';

const SPLASH: ProviderRecord = {
  id: 'splash',
  kind: 'openai_compatible',
  baseURL: 'https://splash.invalid/v1',
  wire: 'chat_completions',
  keyed: false,
  account: {},
  settings: {},
  disabled: false,
};
const OPENROUTER: ProviderRecord = {
  id: 'openrouter',
  kind: 'openrouter',
  baseURL: null,
  wire: 'chat_completions',
  keyed: true,
  account: {},
  settings: {},
  disabled: false,
};
const SPLASH_QWEN: ModelEntryRecord = {
  id: 'e-1',
  providerId: 'splash',
  servedName: 'incoai/Qwen3.8-27B-Splash',
  label: 'incoai/Qwen3.8-27B-Splash',
  family: 'qwen',
  contextWindow: 249_849,
  levels: ['none', 'low', 'high'],
  wire: null,
  preset: null,
  settings: {},
  supportedSettings: null,
  disabled: false,
};
const ROWS = { providers: [SPLASH, OPENROUTER], entries: [SPLASH_QWEN] };

describe('a model key', () => {
  it('splits on its first slash: the provider, then the served name, which may hold more', () => {
    expect(splitModelRef('splash/incoai/Qwen3.8-27B-Splash')).toEqual({
      providerId: 'splash',
      servedName: 'incoai/Qwen3.8-27B-Splash',
    });
    expect(splitModelRef('claude-sonnet-5-5')).toBeNull();
    expect(splitModelRef('/x')).toBeNull();
    expect(splitModelRef('x/')).toBeNull();
    expect(modelRefOf(SPLASH_QWEN)).toBe('splash/incoai/Qwen3.8-27B-Splash');
  });
});

describe('the route a run takes', () => {
  it('is the provider row, its derived key variable, the served name and the entry', () => {
    expect(resolveModelRoute(ROWS, 'splash/incoai/Qwen3.8-27B-Splash')).toEqual({
      providerId: 'splash',
      kind: 'openai_compatible',
      baseURL: 'https://splash.invalid/v1',
      wire: 'chat_completions',
      reasoning: 'reasoning_effort',
      levels: ['none', 'low', 'high'],
      headers: {},
      body: {},
      keyed: false,
      keyEnv: 'ROGO_PROVIDER_SPLASH_KEY',
      servedName: 'incoai/Qwen3.8-27B-Splash',
      entry: SPLASH_QWEN,
    });
  });

  it('runs a model no entry describes on a declared provider, with no entry', () => {
    expect(resolveModelRoute(ROWS, 'splash/other-model').entry).toBeNull();
  });

  it('is refused for a provider with no row, an env URL notwithstanding', () => {
    expect(() => resolveModelRoute(ROWS, 'ollama/qwen3.8:27b')).toThrow(ProviderRouteError);
    expect(() => resolveModelRoute(ROWS, 'ollama/qwen3.8:27b')).toThrow(
      /provider 'ollama' is not declared.*Declared: openrouter, splash/,
    );
  });

  it('is refused for a provider with no URL on this box, naming where it is set', () => {
    expect(() => resolveModelRoute(ROWS, 'openrouter/@preset/rogo-x')).toThrow(
      /provider 'openrouter' has no URL on this box.*ROGO_PROVIDER_OPENROUTER_URL/,
    );
  });

  it('is refused for a disabled provider or a disabled entry, naming it', () => {
    const off = { providers: [{ ...SPLASH, disabled: true }], entries: [SPLASH_QWEN] };
    expect(() => resolveModelRoute(off, 'splash/incoai/Qwen3.8-27B-Splash')).toThrow(
      /provider 'splash' is disabled/,
    );
    const entryOff = { providers: [SPLASH], entries: [{ ...SPLASH_QWEN, disabled: true }] };
    expect(() => resolveModelRoute(entryOff, 'splash/incoai/Qwen3.8-27B-Splash')).toThrow(
      /model entry 'splash\/incoai\/Qwen3.8-27B-Splash' is disabled/,
    );
  });

  it('is refused for a model that names no provider', () => {
    expect(() => resolveModelRoute(ROWS, 'claude-sonnet-5-5')).toThrow(/not '<provider>\/<model>'/);
  });
});

describe('settings', () => {
  it('an entry takes body fields and headers; a provider takes headers only (plan 5b.4)', () => {
    expect(
      entrySettingsSchema.safeParse({
        body: { temperature: 0.2, provider: { sort: 'price' } },
        headers: { 'X-Title': 'rogo' },
      }).success,
    ).toBe(true);
    expect(providerSettingsSchema.safeParse({ headers: { 'X-Title': 'rogo' } }).success).toBe(true);
    expect(providerSettingsSchema.safeParse({ body: { temperature: 0.2 } }).success).toBe(false);
  });

  it('refuse what a run owns: model, messages, tools, stream and the Authorization header', () => {
    const result = entrySettingsSchema.safeParse({
      body: { model: 1, messages: [], tools: [], stream: true, top_p: 1 },
      headers: { authorization: 'Bearer x' },
    });
    expect(result.success).toBe(false);
    const paths = result.error?.issues.map((i: { path: PropertyKey[] }) => i.path.join('.')) ?? [];
    expect(paths.toSorted((a: string, b: string) => a.localeCompare(b))).toEqual([
      'body.messages',
      'body.model',
      'body.stream',
      'body.tools',
      'headers.authorization',
    ]);
  });
});

describe('the credential variable', () => {
  it('is derived from the provider id, never chosen', () => {
    expect(providerKeyEnv('openrouter')).toBe('ROGO_PROVIDER_OPENROUTER_KEY');
  });

  it('lists every _KEY of the family present in an environment and nothing else', () => {
    expect(
      providerKeyEnvsIn({
        ROGO_PROVIDER_OLLAMA_KEY: 'a',
        ROGO_PROVIDER_OPENROUTER_KEY: 'b',
        ROGO_PROVIDER_OPENROUTER_URL: 'c',
        ANTHROPIC_API_KEY: 'd',
      }).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['ROGO_PROVIDER_OLLAMA_KEY', 'ROGO_PROVIDER_OPENROUTER_KEY']);
  });
});

describe('the env URLs the seed copies into empty rows', () => {
  it('reads every non-empty _URL by lowercased id and ignores keys', () => {
    const urls = envProviderUrls({
      PATH: '/bin',
      ROGO_PROVIDER_SPLASH_URL: 'https://mac01.invalid:11500/v1',
      ROGO_PROVIDER_OPENROUTER_URL: '',
      ROGO_PROVIDER_OPENROUTER_KEY: 'k',
    });
    expect([...urls]).toEqual([['splash', 'https://mac01.invalid:11500/v1']]);
  });

  it('refuses a malformed one, naming the variable', () => {
    expect(() => envProviderUrls({ ROGO_PROVIDER_OLLAMA_URL: 'ml01:11434' })).toThrow(
      /ROGO_PROVIDER_OLLAMA_URL.*not an http\(s\) URL/,
    );
  });
});

describe('the seeded rows', () => {
  const keyOf = new Map(SEED_MODEL_ENTRIES.map((e) => [e.id, modelRefOf(e)]));

  it('name only seeded providers, with ids a key variable can spell', () => {
    const providers = new Set(SEED_PROVIDERS.map((p) => p.id));
    for (const p of SEED_PROVIDERS) expect(p.id).toMatch(PROVIDER_ID);
    for (const e of SEED_MODEL_ENTRIES) expect(providers.has(e.providerId)).toBe(true);
  });

  it('give every routed agent the entry its model names', () => {
    for (const agent of SEED_AGENTS) {
      const model = executionProfile(agent.profile).model;
      if (agent.modelEntryId === null) {
        // Claude and the no-model rows name no provider; ml01's provider has no row.
        const ref = model === null ? null : splitModelRef(model);
        expect(ref === null || ref.providerId === 'ollama').toBe(true);
      } else {
        expect(keyOf.get(agent.modelEntryId)).toBe(model);
      }
    }
  });

  // What a run of each seeded agent is handed (`mapAgentToConfig` over the row as the store reads
  // it): the lineage an independence check compares, the harness that runs it, in which mode, on
  // which model and credential, and where its subscription falls back to.
  it('hand each seeded agent on with its family, harness, mode, model and fallback', () => {
    const CREATED = new Date('2026-01-01T00:00:00.000Z');
    const configs = new Map(
      SEED_AGENTS.map((seed) => {
        const agent = mapAgent({
          id: seed.id,
          description: seed.description,
          type: seed.type,
          family: seed.family,
          ...seedAgentFields(seed),
          modelEntryId: seed.modelEntryId,
          modelEntry: SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null,
          configuration: seed.configuration,
          isActive: true,
          createdAt: CREATED,
          updatedAt: CREATED,
        });
        const config = mapAgentToConfig(agent);
        return [
          seed.id,
          {
            family: agent.family,
            type: config.type,
            harness: config.harness,
            mode: config.mode,
            model: config.model,
            authMode: config.authMode,
            fallbacks: (config.subscriptionFallbacks ?? []).map((link) => link.profile),
          },
        ] as const;
      }),
    );
    const none = { family: null, harness: 'none', mode: null, model: null, authMode: null };
    expect(Object.fromEntries(configs)).toEqual({
      [CATALOG_AGENT_IDS.nullAgent]: { ...none, type: 'null', fallbacks: [] },
      [CATALOG_AGENT_IDS.system]: { ...none, type: 'system', fallbacks: [] },
      [CATALOG_AGENT_IDS.human]: { ...none, type: 'human', fallbacks: [] },
      [CATALOG_AGENT_IDS.claudeChain]: {
        family: 'anthropic',
        type: 'model',
        harness: 'claude_code',
        mode: 'headless',
        model: 'claude-opus-5-5',
        authMode: 'subscription',
        fallbacks: ['headless-codex-gpt-6-3-astra'],
      },
      [CATALOG_AGENT_IDS.gptChain]: {
        family: 'openai',
        type: 'model',
        harness: 'codex',
        mode: 'headless',
        model: 'gpt-6.3-astra',
        authMode: 'subscription',
        fallbacks: ['headless-claude-opus-5-5'],
      },
      [CATALOG_AGENT_IDS.gptFast]: {
        family: 'openai',
        type: 'model',
        harness: 'codex',
        mode: 'headless',
        model: 'gpt-6.3-astra',
        authMode: 'subscription',
        fallbacks: ['headless-claude-opus-5-5'],
      },
      [CATALOG_AGENT_IDS.runConversation]: {
        family: 'anthropic',
        type: 'model',
        harness: 'claude_code',
        mode: 'auto_session',
        model: 'claude-opus-5-5',
        authMode: 'subscription',
        fallbacks: [],
      },
    });
  });

  it('serve each preset entry as `@preset/<slug>`, on OpenRouter only (D8)', () => {
    const presets = SEED_MODEL_ENTRIES.filter((e) => e.preset !== null);
    expect(presets.map((e) => e.preset?.slug)).toEqual([
      'rogo-qwen3-8-flash',
      'rogo-deepseek-v4-flash',
    ]);
    for (const entry of presets) {
      expect(entry.providerId).toBe('openrouter');
      expect(entry.servedName).toBe(presetServedName(entry.preset?.slug ?? ''));
      expect(entry.preset?.models.length).toBeGreaterThan(0);
    }
  });
});

function stubPrisma(reads: { count: number; fail?: boolean }): PrismaClient {
  return {
    provider: {
      findMany: () => {
        reads.count += 1;
        if (reads.fail === true) return Promise.reject(new Error('db down'));
        return Promise.resolve([
          {
            id: 'splash',
            kind: 'openai_compatible',
            baseUrl: 'https://s',
            wire: 'chat_completions',
            keyed: false,
            settings: {},
            disabledAt: null,
          },
        ]);
      },
    },
    modelEntry: {
      findMany: () => Promise.resolve([{ ...SPLASH_QWEN, settings: {}, disabledAt: null }]),
    },
  } as unknown as PrismaClient;
}

describe('PrismaProviderRegistry', () => {
  it('reads the rows again once the cache is older than its ttl', async () => {
    const reads = { count: 0 };
    let now = 0;
    const registry = new PrismaProviderRegistry(stubPrisma(reads), 30_000, () => now);
    expect((await registry.route('splash/incoai/Qwen3.8-27B-Splash')).baseURL).toBe('https://s');
    now = 29_999;
    await registry.provider('splash');
    expect(reads.count).toBe(1);
    now = 30_000;
    expect(await registry.entry('splash/incoai/Qwen3.8-27B-Splash')).toEqual(SPLASH_QWEN);
    expect(reads.count).toBe(2);
  });

  it('keeps no failed read: the next call asks the database again', async () => {
    const reads = { count: 0, fail: true };
    const registry = new PrismaProviderRegistry(stubPrisma(reads), 30_000, () => 0);
    await expect(registry.provider('splash')).rejects.toThrow('db down');
    reads.fail = false;
    expect(await registry.provider('splash')).toEqual({
      id: 'splash',
      kind: 'openai_compatible',
      baseURL: 'https://s',
      wire: 'chat_completions',
      keyed: false,
      account: {},
      settings: {},
      disabled: false,
    });
    expect(reads.count).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// What each kind declares, and the headers that carry the key (moved from the jev 0.7
// providers baseline).
// ---------------------------------------------------------------------------

const KINDS = ['openai_compatible', 'openrouter', 'alibaba', 'ollama'] as const;
const WIRES = ['chat_completions', 'responses', 'anthropic_messages'] as const;
const ALL_RUNGS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const NO_MINIMAL = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

describe('what each kind declares', () => {
  // The wires each kind has built, and the efforts each can say there.
  const BUILT = new Map<ProviderKind, ReadonlyMap<Wire, readonly string[]>>([
    [
      'openai_compatible',
      new Map<Wire, readonly string[]>([
        ['chat_completions', ALL_RUNGS],
        ['responses', ALL_RUNGS],
        ['anthropic_messages', NO_MINIMAL],
      ]),
    ],
    ['openrouter', new Map<Wire, readonly string[]>([['chat_completions', ALL_RUNGS]])],
    ['alibaba', new Map<Wire, readonly string[]>([['chat_completions', ALL_RUNGS]])],
    ['ollama', new Map<Wire, readonly string[]>([['chat_completions', ALL_RUNGS]])],
  ]);

  it.each(KINDS)('%s builds its formats and says its levels on each', (kind) => {
    const built = BUILT.get(kind);
    for (const wire of WIRES) {
      const levels = built?.get(wire);
      if (levels === undefined) {
        expect(kindFormat(kind, wire)).toBeNull();
      } else {
        expect(kindFormat(kind, wire)).not.toBeNull();
        expect(formatLevels(kind, wire)).toEqual(levels);
      }
    }
  });

  // _plans/jev/jev-openrouter-and-fallback.md 1.1: OpenRouter and TypeSafe entries can speak
  // System One, no other kind's.
  it('declares the decision wires of each kind', () => {
    const decisionWires = new Map<ProviderKind, readonly Wire[]>([
      ['openai_compatible', []],
      ['openrouter', ['system_one']],
      ['alibaba', []],
      ['ollama', []],
      ['typesafe', ['system_one']],
    ]);
    for (const [kind, wires] of decisionWires) {
      expect(providerKind(kind).decisionWires).toEqual(wires);
    }
  });

  it('turns only the account fields a kind takes into headers', () => {
    expect(providerKind('alibaba').accountHeaders({ workspace: 'ws-1' })).toEqual({
      'X-DashScope-WorkSpace': 'ws-1',
    });
    expect(providerKind('alibaba').accountHeaders({})).toEqual({});
    for (const kind of ['openai_compatible', 'openrouter', 'ollama'] as const) {
      expect(providerKind(kind).accountHeaders({ workspace: 'ws-1' })).toEqual({});
    }
  });
});

describe('key headers per wire', () => {
  const OWNED = new Map<Wire, readonly string[]>([
    ['chat_completions', ['authorization']],
    ['responses', ['authorization']],
    ['anthropic_messages', ['authorization', 'x-api-key']],
  ]);
  const CANDIDATES = ['Authorization', 'authorization', 'X-Api-Key', 'x-api-key', 'X-Title'];

  it.each(WIRES)('refuses on %s exactly the headers that carry the key there', (wire) => {
    const owned = OWNED.get(wire) ?? [];
    for (const name of CANDIDATES) {
      const reason = keyHeaderReason([wire], { [name]: 'v' }, "Provider 'p'");
      expect(reason).toBe(
        owned.includes(name.toLowerCase())
          ? `Provider 'p': '${name}' carries the provider's key on the '${wire}' format; it cannot be a header setting.`
          : null,
      );
    }
  });

  it('names the first wire that refuses when the headers go over several', () => {
    expect(
      keyHeaderReason(['chat_completions', 'anthropic_messages'], { 'X-Api-Key': 'v' }, 'E'),
    ).toBe(
      "E: 'X-Api-Key' carries the provider's key on the 'anthropic_messages' format; it cannot be a header setting.",
    );
    expect(keyHeaderReason([], { authorization: 'v' }, 'E')).toBeNull();
  });
});
