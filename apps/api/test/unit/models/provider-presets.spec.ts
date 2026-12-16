// Presets as model entries (_plans/llm-provider-design/design.md, D8, D15; R22, R42): the config
// Rogo writes, the comparison that decides whether to write at all, the refusals a save meets,
// and the history an edit records. Pure, plus `syncPreset` over a recording stand-in.

import { type EntryPreset, entryPresetSchema } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { SEED_MODEL_ENTRIES } from '../../../prisma/seed-agents.js';
import { editEntry, entryCreated } from '../../../src/models/core/domain/providers/changes.js';
import {
  type DesignatedPreset,
  newEntryPresetReason,
  type PresetConfig,
  presetConfigOf,
  presetDiffers,
  presetEditReason,
} from '../../../src/models/core/domain/providers/presets.js';
import type { ModelEntryRecord } from '../../../src/models/core/domain/providers/provider.js';
import { syncPreset } from '../../../src/models/core/ports/ProviderPresets.port.js';

const PRESET: EntryPreset = {
  slug: 'rogo-qwen3-8-flash',
  models: ['qwen/qwen3.8-flash', 'qwen/qwen3-coder-next', 'qwen/qwen3.8-27b'],
  parameters: {},
};

function designated(config: PresetConfig, systemPrompt: string | null = null): DesignatedPreset {
  return { versionId: 'ver-1', version: 1, config, systemPrompt };
}

// The two designated versions as OpenRouter's GET answered on 2026-10-02 (implementation plan,
// Phase 3 findings and 3.7): the Qwen preset's version 2, with Qwen's recommended sampling, and
// the DeepSeek preset's version 1, no keys beside the chain; no system prompt on either.
const ON_OPENROUTER: Readonly<Record<string, PresetConfig>> = {
  'rogo-qwen3-8-flash': {
    temperature: 1,
    top_p: 0.95,
    top_k: 20,
    model: 'qwen/qwen3.8-flash',
    models: ['qwen/qwen3.8-flash', 'qwen/qwen3-coder-next', 'qwen/qwen3.8-27b'],
  },
  'rogo-deepseek-v4-flash': {
    model: 'deepseek/deepseek-v4-flash-0731',
    models: [
      'deepseek/deepseek-v4-flash-0731',
      'deepseek/deepseek-v4-flash',
      'deepseek/deepseek-v3.2',
    ],
  },
};

function bySlug(a: string, b: string): number {
  return a.localeCompare(b);
}

describe('entryPresetSchema', () => {
  it('takes a slug of lowercase words joined by single dashes, and nothing else', () => {
    for (const slug of ['rogo-qwen3-8-flash', 'a', 'a1-b2']) {
      expect(entryPresetSchema.safeParse({ ...PRESET, slug }).success).toBe(true);
    }
    for (const slug of ['', '-a', 'a-', 'a--b', 'A', 'a_b', 'a b', 'a/b']) {
      expect(entryPresetSchema.safeParse({ ...PRESET, slug }).success).toBe(false);
    }
  });

  it('refuses `model` and `models` among the parameters, and an empty or long chain', () => {
    for (const parameters of [{ model: 'x' }, { models: ['x'] }]) {
      expect(entryPresetSchema.safeParse({ ...PRESET, parameters }).success).toBe(false);
    }
    expect(entryPresetSchema.safeParse({ ...PRESET, models: [] }).success).toBe(false);
    const eleven = Array.from({ length: 11 }, (_, i) => `m/${String(i)}`);
    expect(entryPresetSchema.safeParse({ ...PRESET, models: eleven }).success).toBe(false);
  });
});

describe('presetConfigOf', () => {
  it('is the chain as `model` (its first) and `models`, beside the parameters', () => {
    expect(
      presetConfigOf({ ...PRESET, parameters: { temperature: 0.2, provider: { sort: 'price' } } }),
    ).toEqual({
      temperature: 0.2,
      provider: { sort: 'price' },
      model: 'qwen/qwen3.8-flash',
      models: PRESET.models,
    });
  });

  it('is exactly what OpenRouter holds for each seeded preset, so a seeded boot writes nothing', () => {
    const seeded = SEED_MODEL_ENTRIES.flatMap((entry) =>
      entry.preset === null ? [] : [entry.preset],
    );
    expect(seeded.map((preset) => preset.slug).toSorted(bySlug)).toEqual(
      Object.keys(ON_OPENROUTER).toSorted(bySlug),
    );
    for (const preset of seeded) {
      const held = new Map(Object.entries(ON_OPENROUTER)).get(preset.slug) ?? {};
      expect(presetDiffers(presetConfigOf(preset), designated(held))).toBe(false);
    }
  });
});

describe('presetDiffers', () => {
  const desired = presetConfigOf({ ...PRESET, parameters: { temperature: 0.2 } });

  it('is false for the same config in another key order', () => {
    const reordered = { models: PRESET.models, temperature: 0.2, model: 'qwen/qwen3.8-flash' };
    expect(presetDiffers(desired, designated(reordered))).toBe(false);
  });

  it('is true when there is no version yet', () => {
    expect(presetDiffers(desired, null)).toBe(true);
  });

  it('is true for the chain in another order, another parameter, or one missing', () => {
    const reversed = { ...desired, models: PRESET.models.toReversed() };
    expect(presetDiffers(desired, designated(reversed))).toBe(true);
    expect(presetDiffers(desired, designated({ ...desired, temperature: 0.3 }))).toBe(true);
    expect(presetDiffers(desired, designated({ ...desired, top_p: 0.9 }))).toBe(true);
    const withoutTemperature = { model: 'qwen/qwen3.8-flash', models: PRESET.models };
    expect(presetDiffers(desired, designated(withoutTemperature))).toBe(true);
  });

  it('is true for a version with a system prompt Rogo never wrote, and not for an empty one', () => {
    expect(presetDiffers(desired, designated(desired, 'Be brief.'))).toBe(true);
    expect(presetDiffers(desired, designated(desired, ''))).toBe(false);
  });
});

describe('syncPreset', () => {
  const target = { id: 'openrouter', keyed: true, baseURL: 'https://openrouter.test/api/v1' };

  function store(current: DesignatedPreset | null) {
    const writes: { slug: string; config: PresetConfig }[] = [];
    return {
      writes,
      presets: {
        designated: () => Promise.resolve(current),
        write: (_provider: typeof target, slug: string, config: PresetConfig) => {
          writes.push({ slug, config });
          return Promise.resolve({ versionId: 'ver-2' });
        },
      },
    };
  }

  it('writes nothing when the designated version is already the entry’s', async () => {
    const { writes, presets } = store(designated(presetConfigOf(PRESET)));
    expect(await syncPreset(presets, target, PRESET)).toBeNull();
    expect(writes).toEqual([]);
  });

  it('writes the entry’s config when the designated version differs, or there is none', async () => {
    for (const current of [designated({ model: 'other', models: ['other'] }), null]) {
      const { writes, presets } = store(current);
      expect(await syncPreset(presets, target, PRESET)).toEqual({ versionId: 'ver-2' });
      expect(writes).toEqual([{ slug: PRESET.slug, config: presetConfigOf(PRESET) }]);
    }
  });
});

describe('newEntryPresetReason', () => {
  it('takes a preset served as `@preset/<slug>` on a kind with presets', () => {
    expect(newEntryPresetReason('openrouter', '@preset/rogo-qwen3-8-flash', PRESET)).toBeNull();
  });

  it('refuses a preset on a kind without presets, naming the kind', () => {
    expect(newEntryPresetReason('openai_compatible', '@preset/rogo-qwen3-8-flash', PRESET)).toBe(
      'OpenAI-compatible providers have no presets: add the entry without one, under the name ' +
        'the provider serves the model as.',
    );
    expect(newEntryPresetReason('alibaba', '@preset/rogo-qwen3-8-flash', PRESET)).toContain(
      'Alibaba Cloud Model Studio',
    );
  });

  it('refuses a served name that is not the slug’s, naming the one it must be', () => {
    expect(newEntryPresetReason('openrouter', 'qwen/qwen3.8-flash', PRESET)).toBe(
      "A preset entry is served as '@preset/rogo-qwen3-8-flash': the served name " +
        "'qwen/qwen3.8-flash' is not that. Send '@preset/rogo-qwen3-8-flash' as the served name, " +
        'or another slug.',
    );
  });

  it('refuses a preset’s served name without its preset on a kind with presets, only there', () => {
    expect(newEntryPresetReason('openrouter', '@preset/hand-made', null)).toContain(
      'Rogo writes every preset it runs',
    );
    expect(newEntryPresetReason('openrouter', 'qwen/qwen3.8-flash', null)).toBeNull();
    expect(newEntryPresetReason('openai_compatible', '@preset/hand-made', null)).toBeNull();
  });
});

describe('presetEditReason', () => {
  it('takes another chain and parameters under the same slug', () => {
    const edited = { ...PRESET, models: ['qwen/qwen3.8-27b'], parameters: { temperature: 0 } };
    expect(presetEditReason('openrouter', '@preset/rogo-qwen3-8-flash', edited)).toBeNull();
  });

  it('refuses another slug: it is the served name, which never changes', () => {
    expect(
      presetEditReason('openrouter', '@preset/rogo-qwen3-8-flash', { ...PRESET, slug: 'other' }),
    ).toBe(
      "A preset's slug is its entry's served name, which never changes: " +
        "'@preset/rogo-qwen3-8-flash' is not '@preset/other'. A preset under another slug is a " +
        'new entry.',
    );
  });

  it('refuses a preset on a kind without presets', () => {
    expect(presetEditReason('openai_compatible', '@preset/rogo-qwen3-8-flash', PRESET)).toContain(
      'OpenAI-compatible providers have no presets',
    );
  });
});

describe('the history of a preset', () => {
  const ENTRY: ModelEntryRecord = {
    id: '00000000-0000-4000-8000-000000000050',
    providerId: 'openrouter',
    servedName: '@preset/rogo-qwen3-8-flash',
    label: 'qwen3-8-flash',
    family: 'qwen',
    contextWindow: 256_000,
    levels: [],
    wire: null,
    preset: { ...PRESET, parameters: { temperature: 0.2, top_p: 0.9 } },
    settings: {},
    supportedSettings: null,
    disabled: false,
  };

  it('records the preset with the entry’s creation', () => {
    expect(entryCreated(ENTRY).after).toMatchObject({ preset: ENTRY.preset });
  });

  it('records a moved chain or parameters as one change, before and after', () => {
    const preset = { ...PRESET, models: ['qwen/qwen3.8-27b'] };
    const { set, changes } = editEntry(ENTRY, { preset });
    expect(set).toEqual({ preset });
    expect(changes).toEqual([
      {
        eventType: 'model_entry.preset_changed',
        providerId: 'openrouter',
        entryId: ENTRY.id,
        before: ENTRY.preset,
        after: preset,
      },
    ]);
  });

  it('records nothing for the same preset with its parameters in another order', () => {
    const preset = { ...PRESET, parameters: { top_p: 0.9, temperature: 0.2 } };
    expect(editEntry(ENTRY, { preset })).toEqual({ set: {}, changes: [] });
  });
});
