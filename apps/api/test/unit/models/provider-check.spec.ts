// `pnpm provider:check <id>` (llm-provider-design D11, R28; implementation plan
// 4.5): the parts that decide what it runs and what it prints. The turn itself
// is a real model and is never run here.

import { EFFORT_RUNGS } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import { SEED_PROVIDERS, seedModelEntries } from '../../../prisma/seed-agents.js';
import {
  checkTarget,
  checkVerdict,
  decisionModelLine,
  entrySummary,
  errorClassOf,
  excerpt,
  harnessFor,
  isDecisionModel,
  parseProviderCheckArgs,
  turnEffort,
  turnPlan,
  UsageError,
} from '../../../scripts/provider-check.js';
import {
  HeadlessRunError,
  type RunResult,
} from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { ProviderUnavailableError } from '../../../src/models/core/domain/providers/errors.js';
import {
  fakeEntry,
  fakeProvider,
} from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';

describe('parseProviderCheckArgs', () => {
  it('takes one provider id, with or without the `--` pnpm forwards', () => {
    expect(parseProviderCheckArgs(['openrouter'])).toEqual({ providerId: 'openrouter' });
    expect(parseProviderCheckArgs(['--', 'splash'])).toEqual({ providerId: 'splash' });
  });

  it('refuses no id, two ids, a flag, or something that is not an id', () => {
    expect(() => parseProviderCheckArgs([])).toThrow(UsageError);
    expect(() => parseProviderCheckArgs(['a', 'b'])).toThrow(/one provider at a time/);
    expect(() => parseProviderCheckArgs(['--all'])).toThrow(UsageError);
    expect(() => parseProviderCheckArgs(['Open-Router'])).toThrow(/is not a provider id/);
  });
});

describe('checkTarget', () => {
  const rows = {
    providers: [
      fakeProvider({ id: 'splash', kind: 'openai_compatible', baseURL: 'https://splash.test/v1' }),
      fakeProvider({
        id: 'openrouter',
        kind: 'openrouter',
        baseURL: 'https://or.test/api/v1',
        keyed: true,
      }),
      fakeProvider({ id: 'vllm', kind: 'openai_compatible', baseURL: null }),
      fakeProvider({
        id: 'old',
        kind: 'openai_compatible',
        baseURL: 'https://old.test/v1',
        disabled: true,
      }),
    ],
    entries: [],
  };

  it('lets a provider with a URL, enabled, and its key when keyed, through', () => {
    expect(checkTarget(rows, 'splash', false)).toEqual({
      provider: rows.providers[0],
      baseURL: 'https://splash.test/v1',
    });
    expect(checkTarget(rows, 'openrouter', true)).toMatchObject({
      baseURL: 'https://or.test/api/v1',
    });
  });

  const refused = (id: string, keySet = false) => checkTarget(rows, id, keySet);

  it('names what is missing, and where it is set', () => {
    expect(refused('ollama')).toEqual({
      refused: "no provider row has id 'ollama'. Declared: old, openrouter, splash, vllm.",
    });
    expect(refused('openrouter')).toEqual({
      refused:
        "provider 'openrouter': keyed, but ROGO_PROVIDER_OPENROUTER_KEY is not set on this box.",
    });
    expect(refused('vllm')).toEqual({
      refused: "provider 'vllm': no URL on this box — set it on the Providers page.",
    });
    expect(refused('old', true)).toEqual({
      refused: "provider 'old': disabled — enable it on the Providers page.",
    });
  });
});

describe('harnessFor', () => {
  it('picks the harness that runs headless over the wire, by its declaration', () => {
    expect(harnessFor('chat_completions')).toBe('dsh');
    expect(harnessFor('anthropic_messages')).toBe('dsh');
  });
});

describe('turnEffort', () => {
  it("is the entry's highest level up to high", () => {
    expect(turnEffort(['none', 'low', 'medium', 'high', 'xhigh', 'max'], EFFORT_RUNGS)).toBe(
      'high',
    );
    expect(turnEffort(['low', 'medium'], EFFORT_RUNGS)).toBe('medium');
  });

  it('sends none when the entry states no levels', () => {
    expect(turnEffort([], EFFORT_RUNGS)).toBeUndefined();
  });

  it('takes the lowest when every level is above high', () => {
    expect(turnEffort(['max', 'xhigh'], EFFORT_RUNGS)).toBe('xhigh');
  });

  it('keeps to the levels the harness can express', () => {
    expect(turnEffort(['minimal', 'high'], ['low', 'medium'])).toBeUndefined();
    expect(turnEffort(['medium', 'high'], ['low', 'medium'])).toBe('medium');
  });
});

describe('entrySummary', () => {
  const entry = fakeEntry({
    id: 'e1',
    providerId: 'splash',
    servedName: 'incoai/Qwen3.8-27B-Splash',
    label: 'qwen',
    family: 'qwen',
    contextWindow: 131_072,
  });
  const listed = [
    {
      servedName: 'incoai/Qwen3.8-27B-Splash',
      name: null,
      contextWindow: 262_144,
      supportedParameters: null,
    },
  ];

  it('passes a turn whose final text holds PONG, with what discovery listed', () => {
    expect(
      entrySummary({
        entry,
        harness: 'dsh',
        effort: 'high',
        models: listed,
        outcome: { durationMs: 4200, finalText: 'PONG\n' },
      }),
    ).toEqual({
      servedName: 'incoai/Qwen3.8-27B-Splash',
      model: 'splash/incoai/Qwen3.8-27B-Splash',
      harness: 'dsh',
      effort: 'high',
      listed: true,
      listedWindow: 262_144,
      entryWindow: 131_072,
      turn: 'PASS',
      durationMs: 4200,
      finalText: 'PONG',
    });
  });

  it('fails a turn that answered something else', () => {
    const summary = entrySummary({
      entry,
      harness: 'dsh',
      effort: undefined,
      models: [],
      outcome: { durationMs: 10, finalText: 'pong?' },
    });
    expect(summary).toMatchObject({
      turn: 'FAIL',
      effort: null,
      listed: false,
      listedWindow: null,
      error: 'the final text does not contain PONG',
    });
    expect(summary).not.toHaveProperty('errorClass');
  });

  it('fails a turn that threw, with the class it carries and an excerpt of why', () => {
    const summary = entrySummary({
      entry,
      harness: 'dsh',
      effort: 'high',
      models: null,
      outcome: {
        durationMs: 5000,
        error: new ProviderUnavailableError(
          'splash',
          'https://splash.test/v1',
          'no answer within 5 s.',
          'timeout',
        ),
      },
    });
    expect(summary).toMatchObject({
      turn: 'FAIL',
      listed: null,
      errorClass: 'timeout',
      error: "provider 'splash' at https://splash.test/v1 is not answering: no answer within 5 s.",
      finalText: '',
    });
  });
});

describe('errorClassOf', () => {
  it('reads the class off the error or a cause it wraps, else unknown', () => {
    const unavailable = new ProviderUnavailableError('s', 'https://s', 'down', 'unreachable');
    expect(errorClassOf(unavailable)).toBe('unreachable');
    expect(errorClassOf(new HeadlessRunError(unavailable, {} as RunResult))).toBe('unreachable');
    expect(errorClassOf(new Error('turn failed: 429'))).toBe('unknown');
    expect(errorClassOf('boom')).toBe('unknown');
  });
});

describe('excerpt', () => {
  it('flattens whitespace and cuts a long text', () => {
    expect(excerpt('  a\n\n b ')).toBe('a b');
    const long = excerpt('x'.repeat(500));
    expect(long).toHaveLength(160);
    expect(long.endsWith('…')).toBe(true);
  });
});

// Phase 0 baseline of _plans/jev/jev-openrouter-and-fallback.md (0.1): `pnpm
// provider:check openrouter` on the seeded rows, cut to today's entry ids — its
// two presets. Each runs a dsh turn at high; both answering, the summary is
// PASS. 1.5 lists a System One entry as a decision model rather than a FAIL,
// and Phase 2 seeds three (`…0074`–`…0076`); the cut leaves
// them out, so these rows hold after both.
describe('provider:check openrouter, as today (Phase 0 baseline)', () => {
  const OR_QWEN_FLASH = '00000000-0000-4000-8000-000000000050';
  const OR_DEEPSEEK_V4 = '00000000-0000-4000-8000-000000000051';
  const TODAY_OPENROUTER_ENTRY_IDS = [OR_QWEN_FLASH, OR_DEEPSEEK_V4];
  const seeded = SEED_PROVIDERS.find((p) => p.id === 'openrouter');
  if (seeded === undefined) throw new Error('openrouter is not seeded');
  const provider = fakeProvider({ ...seeded, baseURL: 'https://or.test/api/v1' });
  // OpenRouter's plain `/models` lists models, never a preset.
  const models = [
    {
      servedName: 'qwen/qwen3.8-flash',
      name: null,
      contextWindow: 262_144,
      supportedParameters: null,
    },
  ];

  it('each preset a dsh turn at high, both answering PASS', () => {
    const entries = seedModelEntries()
      .filter((e) => e.providerId === 'openrouter' && TODAY_OPENROUTER_ENTRY_IDS.includes(e.id))
      .map((e) => fakeEntry(e));
    expect(entries.map((e) => e.id)).toEqual(TODAY_OPENROUTER_ENTRY_IDS);

    const plans = entries.map((entry) => turnPlan(provider, entry));
    expect(plans).toEqual([
      { wire: 'chat_completions', harness: 'dsh', effort: 'high' },
      { wire: 'chat_completions', harness: 'dsh', effort: 'high' },
    ]);

    // Each line as the run prints it once its turn answered PONG.
    const summaries = entries.map((entry) => {
      const { harness, effort } = turnPlan(provider, entry);
      return entrySummary({
        entry,
        harness,
        effort,
        models,
        outcome: { durationMs: 1500, finalText: 'PONG' },
      });
    });
    expect(summaries).toEqual([
      {
        servedName: '@preset/rogo-qwen3-8-flash',
        model: 'openrouter/@preset/rogo-qwen3-8-flash',
        harness: 'dsh',
        effort: 'high',
        listed: false,
        listedWindow: null,
        entryWindow: 256_000,
        turn: 'PASS',
        durationMs: 1500,
        finalText: 'PONG',
      },
      {
        servedName: '@preset/rogo-deepseek-v4-flash',
        model: 'openrouter/@preset/rogo-deepseek-v4-flash',
        harness: 'dsh',
        effort: 'high',
        listed: false,
        listedWindow: null,
        entryWindow: 163_840,
        turn: 'PASS',
        durationMs: 1500,
        finalText: 'PONG',
      },
    ]);
    expect(checkVerdict(summaries, models)).toEqual({
      pass: true,
      line: 'PASS — 2 of 2 entries answered',
    });
  });

  it('says FAIL with what failed: the turns first, else discovery', () => {
    const entry = fakeEntry({
      id: OR_QWEN_FLASH,
      providerId: 'openrouter',
      servedName: '@preset/rogo-qwen3-8-flash',
      label: 'qwen3-8-flash',
      family: 'qwen',
      contextWindow: 256_000,
    });
    const line = (finalText: string) =>
      entrySummary({
        entry,
        harness: 'dsh',
        effort: 'high',
        models,
        outcome: { durationMs: 10, finalText },
      });
    const passed = line('PONG');
    const failed = line('pong?');
    expect(checkVerdict([passed, failed], models)).toEqual({
      pass: false,
      line: 'FAIL — 1 of 2 entries failed their turn',
    });
    expect(checkVerdict([passed, failed], null)).toEqual({
      pass: false,
      line: 'FAIL — 1 of 2 entries failed their turn',
    });
    expect(checkVerdict([passed, passed], null)).toEqual({
      pass: false,
      line: 'FAIL — discovery failed',
    });
  });

  it('runs no turn over system_one: no harness runs headless over it', () => {
    expect(harnessFor('system_one')).toBeNull();
    expect(
      turnPlan(
        provider,
        fakeEntry({
          id: 'e-jev',
          providerId: 'openrouter',
          servedName: 'typesafe/jev-1.13',
          label: 'jev',
          family: 'jev',
          contextWindow: 32_000,
          wire: 'system_one',
        }),
      ),
    ).toEqual({ wire: 'system_one', harness: null, effort: undefined });
  });
});

// A System One entry is a decision model: listed, sent nothing, and the check
// stays PASS (_plans/jev/jev-openrouter-and-fallback.md 1.5).
describe('provider:check, a decision model among the entries', () => {
  const openrouter = fakeProvider({
    id: 'openrouter',
    kind: 'openrouter',
    baseURL: 'https://or.test/api/v1',
    keyed: true,
  });
  const typesafe = fakeProvider({
    id: 'typesafe',
    kind: 'typesafe',
    baseURL: 'https://ts.test/v1',
    wire: 'system_one',
    keyed: true,
  });
  const preset = fakeEntry({
    id: 'e-preset',
    providerId: 'openrouter',
    servedName: '@preset/rogo-qwen3-8-flash',
    label: 'qwen3-8-flash',
    family: 'qwen',
    contextWindow: 256_000,
    levels: EFFORT_RUNGS,
  });
  const jevOnOpenRouter = fakeEntry({
    id: 'e-jev',
    providerId: 'openrouter',
    servedName: 'typesafe/jev-1.13',
    label: 'jev-1.13',
    family: 'jev',
    contextWindow: 32_000,
    wire: 'system_one',
  });
  // Inheriting its provider's wire.
  const jevDirect = fakeEntry({
    id: 'e-jev-direct',
    providerId: 'typesafe',
    servedName: 'jev-1.13.0',
    label: 'jev-1.13.0',
    family: 'jev',
    contextWindow: 64_000,
  });
  // OpenRouter's plain `/models`: chat models, never a decision model.
  const orModels = [
    {
      servedName: 'qwen/qwen3.8-flash',
      name: null,
      contextWindow: 262_144,
      supportedParameters: null,
    },
  ];

  it("is an entry on its kind's decision wire, its own or its provider's", () => {
    expect(isDecisionModel(openrouter, jevOnOpenRouter)).toBe(true);
    expect(isDecisionModel(typesafe, jevDirect)).toBe(true);
    expect(isDecisionModel(openrouter, preset)).toBe(false);
  });

  it('is listed with no turn; not listed by OpenRouter, and that is no failure', () => {
    expect(decisionModelLine(openrouter, jevOnOpenRouter, orModels)).toEqual({
      servedName: 'typesafe/jev-1.13',
      model: 'openrouter/typesafe/jev-1.13',
      wire: 'system_one',
      listed: false,
      entryWindow: 32_000,
      skipped: 'decision model — checked by pnpm decide:try',
    });
    // TypeSafe's own listing has it; a failed discovery says nothing either way.
    const tsModels = [
      { servedName: 'jev-1.13.0', name: null, contextWindow: 64_000, supportedParameters: null },
    ];
    expect(decisionModelLine(typesafe, jevDirect, tsModels)).toMatchObject({
      wire: 'system_one',
      listed: true,
    });
    expect(decisionModelLine(typesafe, jevDirect, null).listed).toBeNull();
  });

  it('leaves the summary PASS, naming the decision models after the turns', () => {
    const answered = entrySummary({
      entry: preset,
      harness: 'dsh',
      effort: 'high',
      models: orModels,
      outcome: { durationMs: 1500, finalText: 'PONG' },
    });
    expect(checkVerdict([answered, answered], orModels, 1)).toEqual({
      pass: true,
      line: 'PASS — 2 of 2 entries answered; 1 decision model listed, checked by pnpm decide:try',
    });
    expect(checkVerdict([answered, answered], orModels, 3).line).toBe(
      'PASS — 2 of 2 entries answered; 3 decision models listed, checked by pnpm decide:try',
    );
    // A provider of decision models alone: its probe and discovery are what is checked here.
    expect(checkVerdict([], [], 1)).toEqual({
      pass: true,
      line: 'PASS — 0 of 0 entries answered; 1 decision model listed, checked by pnpm decide:try',
    });
  });

  it('never turns a failed turn or a failed discovery into a PASS', () => {
    const failed = entrySummary({
      entry: preset,
      harness: 'dsh',
      effort: 'high',
      models: orModels,
      outcome: { durationMs: 10, finalText: 'pong?' },
    });
    expect(checkVerdict([failed], orModels, 2)).toEqual({
      pass: false,
      line: 'FAIL — 1 of 1 entries failed their turn',
    });
    expect(checkVerdict([], null, 1)).toEqual({ pass: false, line: 'FAIL — discovery failed' });
  });
});
