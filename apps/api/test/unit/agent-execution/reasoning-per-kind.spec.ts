// Reasoning and wire (llm-provider-design D5, D6; implementation plan 2.1–2.3,
// 6.1–6.2): a model entry's levels and its kind's spelling on its wire reach
// dsh, a raise past the entry's top rung runs at its top rung, and dsh drives
// every wire — with only the `compat` keys dsh-llm-pi-ai takes on each.

import { EFFORT_RUNGS, providerKindSchema, wireSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { harnessCapabilities } from '../../../src/agent-execution/core/domain/execution-profile.js';
import { launchRunFor } from '../../../src/agent-execution/infrastructure/agents/harnesses/acp/AcpSession.js';
import {
  createDshLaunchProfile,
  DSH_LEVELS,
  effortFor,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/dsh/launch-profile.js';
import { kindFormat } from '../../../src/models/core/domain/providers/kinds.js';
import {
  type ModelRoute,
  resolveModelRoute,
} from '../../../src/models/core/domain/providers/route.js';
import {
  fakeEntry,
  fakeProvider,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

const profile = createDshLaunchProfile({ dataDir: '/data' });

function runOn(route: ModelRoute, effort: (typeof EFFORT_RUNGS)[number] | null = 'high') {
  return {
    ...launchRunFor(
      {
        model: `${route.providerId}/${route.servedName}`,
        ...(effort !== null && { effort }),
        permissionMode: 'bypassPermissions',
        authMode: 'none',
        settingSources: [],
        cwd: '/wt',
      },
      route,
    ),
    tmpDir: '/data/run-tmp',
  };
}

function modelBlock(route: ModelRoute): Record<string, unknown> {
  const rows = parse(profile.files(runOn(route))[0]?.content ?? '') as {
    id: string;
    config: { providers: Record<string, { api: string; models: Record<string, unknown>[] }> };
  }[];
  const block = rows.find((row) => row.id === 'llm-pi-ai')?.config.providers[route.providerId];
  return { api: block?.api, ...block?.models[0] };
}

describe('the effort vocabulary', () => {
  it('has seven rungs, lowest first; dsh passes them all, Claude Code stops at low', () => {
    expect(EFFORT_RUNGS).toEqual(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
    expect(harnessCapabilities('dsh').efforts).toEqual(EFFORT_RUNGS);
    expect(harnessCapabilities('claude_code').efforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
    expect(harnessCapabilities('dsh').modelApis).toEqual([
      'chat_completions',
      'responses',
      'anthropic_messages',
    ]);
  });
});

describe("dsh is told the model entry, in its kind's spelling", () => {
  it("declares the entry's levels and leaves pi-ai's openai format unwritten", () => {
    const route = {
      ...routeThrough('splash', 'splash/qwen'),
      levels: ['none', 'low', 'high'] as const,
    };
    expect(modelBlock(route)).toEqual({
      api: 'openai-completions',
      id: 'qwen',
      // dsh names reasoning off `off`; the wire still says `none` (R21).
      reasoningEfforts: { off: 'none', low: 'low', high: 'high' },
    });
  });

  it("tells OpenRouter's kind to send reasoning.effort", () => {
    const route: ModelRoute = {
      ...routeThrough('openrouter', 'openrouter/@preset/x'),
      kind: 'openrouter',
      reasoning: kindFormat('openrouter', 'chat_completions')?.reasoning ?? null,
    };
    expect(modelBlock(route)['compat']).toEqual({ thinkingFormat: 'openrouter' });
  });

  it("sends the provider's free-form headers on its route", () => {
    const route: ModelRoute = { ...routeThrough('gw', 'gw/m'), headers: { 'X-Title': 'rogo' } };
    const rows = parse(profile.files(runOn(route))[0]?.content ?? '') as {
      id: string;
      config: { providers: Record<string, { headers?: Record<string, string> }> };
    }[];
    expect(rows.find((row) => row.id === 'llm-pi-ai')?.config.providers['gw']?.headers).toEqual({
      'X-Title': 'rogo',
    });
  });

  it("tells Alibaba's kind to send enable_thinking, with the workspace as a header", () => {
    const rows = {
      providers: [
        fakeProvider({
          id: 'alibaba',
          kind: 'alibaba',
          baseURL: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
          keyed: true,
          account: { workspace: 'ws-1' },
          settings: { headers: { 'X-Title': 'rogo' } },
        }),
      ],
      entries: [],
    };
    const route = resolveModelRoute(rows, 'alibaba/qwen3.8-plus');
    expect(route.headers).toEqual({ 'X-DashScope-WorkSpace': 'ws-1', 'X-Title': 'rogo' });
    expect(modelBlock(route)['compat']).toEqual({ thinkingFormat: 'qwen' });
  });

  it("takes the spelling from the kind on the route's wire, none on a format not built", () => {
    const rows = {
      providers: [
        fakeProvider({ id: 'openrouter', kind: 'openrouter', baseURL: 'https://or.fixture/v1' }),
        fakeProvider({
          id: 'or_responses',
          kind: 'openrouter',
          baseURL: 'https://or.fixture/v1',
          wire: 'responses',
        }),
      ],
      entries: [],
    };
    expect(resolveModelRoute(rows, 'openrouter/m').reasoning).toBe('openrouter_reasoning');
    expect(resolveModelRoute(rows, 'or_responses/m').reasoning).toBeNull();
  });

  it('refuses a route whose kind has no spelling on its wire', () => {
    const route: ModelRoute = { ...routeThrough('gw', 'gw/m'), reasoning: null };
    expect(() => profile.files(runOn(route))).toThrow(/has no 'chat_completions' format built/);
  });
});

describe("dsh's level names", () => {
  it('are the only keys a reasoningEfforts map carries, whatever the entry states', () => {
    const route = routeThrough('splash', 'splash/qwen');
    const keys = Object.keys(modelBlock(route)['reasoningEfforts'] as Record<string, string>);
    expect(keys.every((key) => (DSH_LEVELS as readonly string[]).includes(key))).toBe(true);
    expect(keys).toHaveLength(7);
  });

  it('is what the effort config option is set to: off for none', () => {
    expect(profile.configOptions(runOn(routeThrough('splash', 'splash/qwen'), 'none'))).toEqual([
      { id: 'reasoning_effort', value: 'off' },
    ]);
  });
});

describe('the effort dsh is told', () => {
  it('is the one asked for when the model takes it', () => {
    expect(effortFor('high', EFFORT_RUNGS)).toBe('high');
    expect(effortFor('none', ['none', 'high'])).toBe('none');
  });

  it("is the entry's highest rung below a raise past its top", () => {
    expect(effortFor('xhigh', ['low', 'medium', 'high'])).toBe('high');
    expect(effortFor('max', ['none', 'low'])).toBe('low');
  });

  it('is the lowest the model takes when it takes nothing at or below the ask', () => {
    expect(effortFor('low', ['high', 'max'])).toBe('high');
  });

  it('reaches the reasoning_effort config option clamped', () => {
    const route = { ...routeThrough('splash', 'splash/qwen'), levels: ['low', 'high'] as const };
    expect(profile.configOptions(runOn(route, 'xhigh'))).toEqual([
      { id: 'reasoning_effort', value: 'high' },
    ]);
  });
});

// The `compat` keys dsh-llm-pi-ai 0.1.2-rc.1 takes per pi-ai api (its
// COMPLETIONS / RESPONSES / anthropic-messages gates). Any other key refuses
// the whole provider block, so every run on the provider fails — and the live
// cases, all on Splash, write too little `compat` to catch it.
const COMPAT_KEYS: Readonly<Record<string, readonly string[]>> = {
  'openai-completions': [
    'supportsStore',
    'supportsDeveloperRole',
    'supportsReasoningEffort',
    'supportsUsageInStreaming',
    'supportsFinishReason',
    'maxTokensField',
    'requiresToolResultName',
    'requiresAssistantAfterToolResult',
    'requiresThinkingAsText',
    'requiresReasoningContentOnAssistantMessages',
    'thinkingFormat',
    'chatTemplateKwargs',
    'chatTemplateArgs',
    'supportsThinkingTokenBudget',
    'supportsStrictMode',
    'cacheControlFormat',
    'supportsLongCacheRetention',
  ],
  'openai-responses': ['supportsDeveloperRole', 'supportsStrictMode', 'supportsLongCacheRetention'],
  'anthropic-messages': [
    'supportsEagerToolInputStreaming',
    'supportsLongCacheRetention',
    'supportsCacheControlOnTools',
    'supportsTemperature',
    'forceAdaptiveThinking',
    'allowEmptySignature',
    'supportsStrictTools',
  ],
};

describe('every kind × format dsh is handed', () => {
  for (const kind of providerKindSchema.options) {
    for (const wire of wireSchema.options) {
      const format = kindFormat(kind, wire);
      const rows = {
        providers: [fakeProvider({ id: 'p', kind, baseURL: 'https://p.test/v1', wire })],
        // Every declared setting set, the cap among them, so the cap's compat
        // switch is written where the wire takes one.
        entries: [
          fakeEntry({
            id: 'e',
            providerId: 'p',
            servedName: 'm',
            label: 'm',
            family: 'f',
            contextWindow: 32_000,
            settings: {
              body: Object.fromEntries(
                (format?.settings ?? [])
                  .filter((s) => s.type === 'integer' || s.type === 'number')
                  .map((s) => [s.key, 1]),
              ),
            },
          }),
        ],
      };
      const route = resolveModelRoute(rows, 'p/m');
      // A wire dsh does not drive at all (System One, a decision model's, jev 2.1) is refused
      // before any format is looked at.
      if (!harnessCapabilities('dsh').modelApis.includes(wire)) {
        it(`${kind} on ${wire}: refused, dsh does not drive the wire`, () => {
          expect(() => profile.files(runOn(route))).toThrow(
            `dsh does not drive the '${wire}' wire`,
          );
        });
        continue;
      }
      if (format === null) {
        it(`${kind} on ${wire}: refused, the format is not built`, () => {
          expect(() => profile.files(runOn(route))).toThrow(`has no '${wire}' format built`);
        });
        continue;
      }
      it(`${kind} on ${wire}: only the compat keys its api takes`, () => {
        const block = modelBlock(route);
        const takes = new Map(Object.entries(COMPAT_KEYS)).get(String(block['api'])) ?? [];
        const compat = Object.keys(block['compat'] ?? {});
        expect(compat.filter((key) => !takes.includes(key))).toEqual([]);
        expect(block['maxTokens']).toBe(1);
      });
    }
  }

  it('says thinking adaptively on Anthropic Messages, so the effort reaches Splash', () => {
    const rows = {
      providers: [
        fakeProvider({
          id: 'm',
          kind: 'openai_compatible',
          baseURL: 'https://splash.test',
          wire: 'anthropic_messages',
        }),
      ],
      entries: [],
    };
    const block = modelBlock(resolveModelRoute(rows, 'm/qwen'));
    expect(block).toMatchObject({
      api: 'anthropic-messages',
      compat: { forceAdaptiveThinking: true, allowEmptySignature: true },
    });
    // No `minimal`: `output_config.effort` cannot say it.
    expect(Object.keys(block['reasoningEfforts'] as Record<string, string>)).toEqual([
      'off',
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ]);
  });
});
