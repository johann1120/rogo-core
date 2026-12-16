// Every setting a provider takes, settable and delivered (implementation plan
// 5b, `_docs/model-settings.md`): kinds declare per format, models narrow,
// a harness in a mode either carries them or is refused them, and dsh is
// handed them in its run patch.

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { supportedMoves } from '../../../prisma/seed-supported.js';
import { launchRunFor } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import { createDshLaunchProfile } from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import type { ModelRoute } from '../../../src/models/core/domain/providers/route.js';
import {
  carriesSettings,
  chainSettings,
  declaredSettings,
  formatReason,
  levelsReason,
  narrowedSettings,
  settingsReason,
  takenSettings,
  untakenSettings,
  wireReason,
} from '../../../src/models/core/domain/providers/settings.js';
import { HttpProviderDiscovery } from '../../../src/models/infrastructure/HttpProviderDiscovery.js';
import { ProvidersReadinessCheck } from '../../../src/platform/core/health/ProvidersReadinessCheck.js';
import { FakeProviderRegistry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

describe('kinds declare, per format', () => {
  it("declares Splash's measured set, and nothing on a format not built yet", () => {
    expect(declaredSettings('openai_compatible', 'chat_completions').map((s) => s.key)).toEqual([
      'temperature',
      'top_p',
      'top_k',
      'seed',
      'stop',
      'max_tokens',
    ]);
    expect(declaredSettings('openrouter', 'responses')).toEqual([]);
  });

  it('never declares what a run owns or what the effort writes', () => {
    for (const kind of ['openai_compatible', 'openrouter', 'alibaba'] as const) {
      const keys = declaredSettings(kind, 'chat_completions').map((s) => s.key);
      for (const owned of [
        'model',
        'messages',
        'tools',
        'stream',
        'reasoning',
        'reasoning_effort',
      ]) {
        expect(keys).not.toContain(owned);
      }
    }
    expect(declaredSettings('alibaba', 'chat_completions').map((s) => s.key)).not.toContain(
      'enable_thinking',
    );
  });
});

describe('models narrow', () => {
  it("keeps the kind's model parameters the catalogue lists; never the gateway field", () => {
    const narrowed = narrowedSettings('openrouter', 'chat_completions', [
      'temperature',
      'tools',
      'top_k',
    ]);
    expect(narrowed).toEqual(['temperature', 'top_k']);
    // `provider` is taken whatever the model lists.
    expect(takenSettings('openrouter', 'chat_completions', narrowed)).toEqual([
      'temperature',
      'top_k',
      'provider',
    ]);
    expect(narrowedSettings('openrouter', 'chat_completions', null)).toBeNull();
  });

  it('takes for a chain what every known model in it takes', () => {
    expect(chainSettings([['a', 'b', 'c'], null, ['b', 'c']])).toEqual(['b', 'c']);
    expect(chainSettings([null, null])).toBeNull();
  });

  it('names what a model no longer takes, without removing it', () => {
    expect(
      untakenSettings('openrouter', 'chat_completions', ['temperature'], {
        temperature: 1,
        top_k: 20,
        provider: {},
      }),
    ).toEqual(['top_k']);
  });

  it('refuses a key the kind does not declare on the format, naming the format', () => {
    expect(
      settingsReason(
        { kind: 'openrouter', wire: 'responses', supported: null, what: 'Entry x' },
        { temperature: 1 },
      ),
    ).toContain("on the 'responses' format");
    // The same setting has another name on another format (plan 6.1).
    expect(
      settingsReason(
        { kind: 'openai_compatible', wire: 'responses', supported: null, what: 'Entry x' },
        { max_tokens: 100 },
      ),
    ).toContain('max_output_tokens');
  });
});

// _plans/jev/jev-openrouter-and-fallback.md 1.2: a decision wire is an entry's, with no preset
// and no levels, and a provider's only as its kind's default. `formatReason`, the agent route's,
// still refuses it.
describe('the wire a provider or entry speaks', () => {
  const PLAIN = { preset: null, levels: [] };
  const PRESET = { slug: 'jev-decide', models: ['typesafe/jev-1.13'], parameters: {} };

  it('takes a decision wire on an entry of a kind that declares it', () => {
    expect(wireReason('openrouter', 'system_one', "Model entry 'o/jev'", PLAIN)).toBeNull();
    expect(wireReason('typesafe', 'system_one', "Model entry 't/jev'", PLAIN)).toBeNull();
  });

  it('refuses a decision entry with a preset, or with levels', () => {
    expect(
      wireReason('openrouter', 'system_one', "Model entry 'o/jev'", {
        preset: PRESET,
        levels: [],
      }),
    ).toBe(
      "Model entry 'o/jev' cannot be a preset on the 'system_one' decision wire: a decision model is sent its served name, never a preset. Add it without one.",
    );
    expect(
      wireReason('typesafe', 'system_one', "Model entry 't/jev'", {
        preset: null,
        levels: ['low', 'high'],
      }),
    ).toBe(
      "Model entry 't/jev' cannot take 'low', 'high' on the 'system_one' decision wire: a decision model is sent no effort, so it takes no levels.",
    );
  });

  it("takes a decision wire on a provider only as its kind's default", () => {
    expect(wireReason('typesafe', 'system_one', "Provider 'typesafe'", 'provider')).toBeNull();
    expect(wireReason('openrouter', 'system_one', "Provider 'openrouter'", 'provider')).toBe(
      "Provider 'openrouter' cannot speak 'system_one': it is a decision wire of provider kind 'openrouter', set on a model entry, never on the provider, whose wire every entry without one of its own takes. It speaks: chat_completions.",
    );
  });

  it('refuses a decision wire on a kind that declares none, naming what it speaks', () => {
    expect(wireReason('openai_compatible', 'system_one', "Model entry 's/q'", PLAIN)).toBe(
      "Model entry 's/q' cannot speak 'system_one': provider kind 'openai_compatible' has no such format built. It speaks: chat_completions, responses, anthropic_messages.",
    );
    for (const kind of ['alibaba', 'ollama'] as const) {
      expect(wireReason(kind, 'system_one', 'Provider x', 'provider')).toContain(
        'It speaks: chat_completions.',
      );
    }
    // An entry hears of its kind's decision wires; a TypeSafe one of its only wire.
    expect(wireReason('openrouter', 'responses', "Model entry 'o/m'", PLAIN)).toBe(
      "Model entry 'o/m' cannot speak 'responses': provider kind 'openrouter' has no such format built. It speaks: chat_completions, system_one.",
    );
    expect(wireReason('typesafe', 'chat_completions', "Provider 't'", 'provider')).toBe(
      "Provider 't' cannot speak 'chat_completions': provider kind 'typesafe' has no such format built. It speaks: system_one.",
    );
  });

  it('takes a built format as before, its levels still checked by levelsReason', () => {
    expect(wireReason('openrouter', 'chat_completions', "Provider 'o'", 'provider')).toBeNull();
    expect(
      wireReason('openai_compatible', 'anthropic_messages', "Model entry 's/q'", {
        preset: null,
        levels: ['minimal'],
      }),
    ).toBeNull();
    expect(
      levelsReason('openai_compatible', 'anthropic_messages', ['minimal'], "Model entry 's/q'"),
    ).toContain("cannot take 'minimal' on the 'anthropic_messages' format");
  });

  it('leaves formatReason refusing every decision wire, for the agent route', () => {
    expect(formatReason('openrouter', 'system_one', "Model entry 'o/jev'")).toContain(
      "cannot speak 'system_one': provider kind 'openrouter' has no such format built",
    );
    expect(formatReason('typesafe', 'system_one', "Model entry 't/jev'")).not.toBeNull();
  });
});

describe('a harness in a mode carries them, or is refused them', () => {
  it('dsh carries them headless and hosted, not in a user session; Claude Code never', () => {
    expect(carriesSettings('dsh', 'headless')).toBe(true);
    expect(carriesSettings('dsh', 'auto_session')).toBe(true);
    expect(carriesSettings('dsh', 'user_session')).toBe(false);
    expect(carriesSettings('claude_code', 'headless')).toBe(false);
    expect(carriesSettings('dsh', null)).toBe(false);
  });
});

describe('dsh is handed them in its run patch', () => {
  const profile = createDshLaunchProfile({ dataDir: '/data' });

  function providerBlock(route: ModelRoute) {
    const run = {
      ...launchRunFor(
        {
          model: `${route.providerId}/${route.servedName}`,
          effort: 'high',
          permissionMode: 'bypassPermissions',
          authMode: 'none',
          settingSources: [],
          cwd: '/wt',
        },
        route,
      ),
      tmpDir: '/data/run-tmp',
    };
    const rows = parse(profile.files(run)[0]?.content ?? '') as {
      id: string;
      config: { providers: Record<string, Record<string, unknown> & { models: unknown[] }> };
    }[];
    return rows.find((row) => row.id === 'llm-pi-ai')?.config.providers[route.providerId];
  }

  it("writes the body on the provider block, max_tokens as the model's maxTokens, and the window", () => {
    const base = routeThrough('splash', 'splash/qwen');
    const block = providerBlock({
      ...base,
      body: { temperature: 1, top_k: 20, max_tokens: 8192 },
      entry: {
        id: 'e-1',
        providerId: 'splash',
        servedName: 'qwen',
        label: 'qwen',
        family: 'qwen',
        contextWindow: 249_849,
        levels: [],
        wire: null,
        preset: null,
        settings: {},
        supportedSettings: null,
        disabled: false,
      },
    });
    expect(block?.['body']).toEqual({ temperature: 1, top_k: 20 });
    expect(block?.models[0]).toMatchObject({
      maxTokens: 8192,
      contextWindow: 249_849,
      compat: { maxTokensField: 'max_tokens' },
    });
  });

  it('writes no body for an entry with none', () => {
    expect(providerBlock(routeThrough('splash', 'splash/qwen'))).not.toHaveProperty('body');
  });
});

describe("the boot's read of what seeded models take", () => {
  const catalogue = [
    {
      servedName: 'a/one',
      name: null,
      contextWindow: null,
      supportedParameters: ['temperature', 'top_k'],
    },
    { servedName: 'a/two', name: null, contextWindow: null, supportedParameters: ['temperature'] },
  ];

  it('moves only an entry whose set changed', () => {
    const moves = supportedMoves(
      [
        {
          entryId: 'preset',
          kind: 'openrouter',
          wire: 'chat_completions',
          servedName: '@preset/x',
          preset: { slug: 'x', models: ['a/one', 'a/two'], parameters: {} },
          supportedSettings: null,
        },
        {
          entryId: 'plain',
          kind: 'openrouter',
          wire: 'chat_completions',
          servedName: 'a/one',
          preset: null,
          supportedSettings: ['temperature', 'top_k'],
        },
      ],
      catalogue,
    );
    expect(moves).toEqual([{ entryId: 'preset', before: null, after: ['temperature'] }]);
  });
});

describe('discovery reads what each model takes', () => {
  it("returns OpenRouter's supported_parameters, and null where a provider lists none", async () => {
    const discovery = new HttpProviderDiscovery({
      env: {},
      fetch: () =>
        Promise.resolve(
          Response.json({
            data: [{ id: 'a/one', supported_parameters: ['temperature', 'tools'] }, { id: 'b' }],
          }),
        ),
    });
    const models = await discovery.models({
      id: 'gw',
      keyed: false,
      kind: 'openrouter',
      wire: 'chat_completions',
      baseURL: 'https://gw.test',
    });
    expect(models.map((m) => m.supportedParameters)).toEqual([['temperature', 'tools'], null]);
  });
});

describe('readiness names a setting a model no longer takes', () => {
  it('lists it without failing', async () => {
    const check = new ProvidersReadinessCheck({
      registry: new FakeProviderRegistry({
        providers: [{ id: 'gw', kind: 'openrouter', baseURL: null }],
        entries: [
          {
            id: 'e-1',
            providerId: 'gw',
            servedName: 'a/one',
            label: 'one',
            family: null,
            contextWindow: null,
            settings: { body: { top_k: 20 } },
            supportedSettings: ['temperature'],
          },
        ],
      }),
      probe: { probe: () => Promise.resolve({ ok: true }) },
      discovery: { keySet: () => false },
      env: {},
    });
    const outcome = await check.run();
    expect(outcome.passed).toBe(true);
    expect(outcome.detail).toContain('gw/a/one holds top_k, which its model no longer takes');
  });
});
