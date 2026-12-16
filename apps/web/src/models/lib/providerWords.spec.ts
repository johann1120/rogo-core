// A model's levels in a few words on the Providers page (llm-provider-design D5): `any` when
// none is stated, `all` for the seven, a range for an unbroken run, else the rungs listed.

import type { ProviderKindInfo } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import {
  catalogueUnreadWords,
  isDecisionWire,
  kindName,
  levelsWords,
  presetWords,
  presetWrittenWords,
  takesAccountField,
  wireWords,
} from './providerWords';

describe('levelsWords', () => {
  it('says any when no level is stated, and all for the seven', () => {
    expect(levelsWords([])).toBe('any');
    expect(levelsWords(['max', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'])).toBe('all');
  });

  it('gives an unbroken run of three or more as a range, in rung order', () => {
    expect(levelsWords(['high', 'low', 'medium'])).toBe('low … high');
    expect(levelsWords(['none', 'minimal', 'low', 'medium', 'high'])).toBe('none … high');
  });

  it('lists a broken run, or a short one', () => {
    expect(levelsWords(['none', 'low', 'high'])).toBe('none, low, high');
    expect(levelsWords(['medium', 'low'])).toBe('low, medium');
  });
});

describe('wireWords', () => {
  it('names each wire', () => {
    expect(wireWords('chat_completions')).toBe('Chat Completions');
    expect(wireWords('responses')).toBe('Responses');
    expect(wireWords('anthropic_messages')).toBe('Anthropic Messages');
  });
});

describe('kindName / takesAccountField / isDecisionWire', () => {
  // Whatever the api serves; nothing about a kind is known here.
  const KINDS: ProviderKindInfo[] = [
    {
      kind: 'alibaba',
      displayName: 'Alibaba Cloud Model Studio',
      defaultWire: 'chat_completions',
      presets: false,
      accountFields: ['workspace'],
      formats: [],
      decisionWires: [],
    },
    {
      kind: 'openrouter',
      displayName: 'OpenRouter',
      defaultWire: 'chat_completions',
      presets: true,
      accountFields: [],
      formats: [],
      decisionWires: ['system_one'],
    },
  ];

  it('reads a kind’s name from the served kinds, the id for one not listed', () => {
    expect(kindName(KINDS, 'alibaba')).toBe('Alibaba Cloud Model Studio');
    expect(kindName(KINDS, 'openai_compatible')).toBe('openai_compatible');
  });

  it('reads whether a kind takes an account field from the served kinds', () => {
    expect(takesAccountField(KINDS, 'alibaba', 'workspace')).toBe(true);
    expect(takesAccountField(KINDS, 'openrouter', 'workspace')).toBe(false);
    expect(takesAccountField(KINDS, 'openai_compatible', 'workspace')).toBe(false);
  });

  // jev-openrouter-and-fallback 1.4: what the api says; nothing while the kind is unknown.
  it('reads whether a wire is a kind’s decision wire from the served kind', () => {
    const [alibaba, openrouter] = KINDS;
    expect(isDecisionWire(openrouter, 'system_one')).toBe(true);
    expect(isDecisionWire(openrouter, 'chat_completions')).toBe(false);
    expect(isDecisionWire(alibaba, 'system_one')).toBe(false);
    expect(isDecisionWire(undefined, 'system_one')).toBe(false);
  });
});

describe('presetWords / presetWrittenWords', () => {
  it('says the model asked for and how many the provider falls back to', () => {
    const preset = { slug: 's', parameters: {} };
    expect(presetWords({ ...preset, models: ['qwen/qwen3.8-flash', 'a/b', 'c/d'] })).toBe(
      'Preset · qwen/qwen3.8-flash → 2 fallbacks',
    );
    expect(presetWords({ ...preset, models: ['qwen/qwen3.8-flash', 'a/b'] })).toBe(
      'Preset · qwen/qwen3.8-flash → 1 fallback',
    );
    expect(presetWords({ ...preset, models: ['qwen/qwen3.8-flash'] })).toBe(
      'Preset · qwen/qwen3.8-flash',
    );
  });

  it('says what a save did to the preset, and nothing when the api did not say', () => {
    expect(presetWrittenWords({ versionId: 'v-7' })).toBe('Wrote preset version v-7.');
    expect(presetWrittenWords(null)).toBe('Preset unchanged.');
    expect(presetWrittenWords()).toBeNull();
  });
});

describe('catalogueUnreadWords', () => {
  it('says why the provider’s list was not read, and nothing when it was', () => {
    expect(catalogueUnreadWords('openrouter', 'it did not answer')).toBe(
      'openrouter’s list of what the model takes could not be read (it did not answer): the list stored before was kept, and the settings were checked against it.',
    );
    expect(catalogueUnreadWords('openrouter', null)).toBeNull();
    expect(catalogueUnreadWords('openrouter')).toBeNull();
  });
});
