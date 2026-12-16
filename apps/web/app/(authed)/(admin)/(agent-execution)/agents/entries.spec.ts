// What an agent can run and fall back to (llm-provider-design D6, D7): the offered entries, the
// chain's choices (same family as the picked entry, not it, not chained, none for a family-less
// one), a link moved up or down, and the roster's line for a chain.

import type { ModelEntry, Provider, Wire } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { fallbackChoices, fallbackLine, moveLink, offeredEntries } from './entries';

function entry(over: Partial<ModelEntry> & Pick<ModelEntry, 'id' | 'label'>): ModelEntry {
  return {
    providerId: 'splash',
    servedName: over.label,
    family: 'qwen',
    contextWindow: null,
    levels: [],
    wire: null,
    preset: null,
    settings: {},
    supportedSettings: null,
    disabled: false,
    agentCount: 0,
    ...over,
  };
}

function provider(over: Partial<Provider> & Pick<Provider, 'id' | 'entries'>): Provider {
  return {
    kind: 'openai_compatible',
    baseUrl: 'http://provider.test/v1',
    wire: 'chat_completions',
    keyed: false,
    account: {},
    keySet: false,
    keyEnv: `ROGO_PROVIDER_${over.id.toUpperCase()}_KEY`,
    settings: {},
    disabled: false,
    ...over,
  };
}

const QWEN = entry({ id: 'qwen', label: 'qwen' });
const QWEN_FLASH = entry({ id: 'qwen-flash', providerId: 'gateway', label: 'qwen-flash' });
const QWEN_MINI = entry({ id: 'qwen-mini', providerId: 'gateway', label: 'qwen-mini' });
const DEEPSEEK = entry({ id: 'deepseek', providerId: 'gateway', label: 'ds', family: 'deepseek' });
const NO_FAMILY = entry({ id: 'nameless', providerId: 'gateway', label: 'nameless', family: null });
const OFF = entry({ id: 'off', providerId: 'gateway', label: 'off', disabled: true });
const ON_RESPONSES = entry({
  id: 'responses',
  providerId: 'gateway',
  label: 'r',
  wire: 'responses',
});

const PROVIDERS = [
  provider({ id: 'splash', entries: [QWEN] }),
  provider({
    id: 'gateway',
    entries: [QWEN_FLASH, QWEN_MINI, DEEPSEEK, NO_FAMILY, OFF, ON_RESPONSES],
  }),
  provider({ id: 'gone', disabled: true, entries: [entry({ id: 'gone-qwen', label: 'g' })] }),
];
const GROUPS = offeredEntries(PROVIDERS, ['chat_completions']);

describe('offeredEntries', () => {
  // An entry's own wire, else its provider's, is the one the harness must drive.
  const BY_WIRE = [
    provider({
      id: 'mixed',
      entries: [
        entry({ id: 'chat', providerId: 'mixed', label: 'chat' }),
        entry({ id: 'own-r', providerId: 'mixed', label: 'own-responses', wire: 'responses' }),
        entry({
          id: 'own-m',
          providerId: 'mixed',
          label: 'own-messages',
          wire: 'anthropic_messages',
        }),
        entry({ id: 'mixed-off', providerId: 'mixed', label: 'off', disabled: true }),
      ],
    }),
    provider({
      id: 'resp',
      wire: 'responses',
      entries: [entry({ id: 'inh-r', providerId: 'resp', label: 'inherits-responses' })],
    }),
    provider({
      id: 'msg',
      wire: 'anthropic_messages',
      entries: [entry({ id: 'inh-m', providerId: 'msg', label: 'inherits-messages' })],
    }),
  ];

  function offered(wires: readonly Wire[]): { provider: string; entries: string[] }[] {
    return offeredEntries(BY_WIRE, wires).map((group) => ({
      provider: group.provider.id,
      entries: group.entries.map((each) => each.label),
    }));
  }

  it('offers, for a harness driving several wires, every enabled entry on any of them', () => {
    expect(offered(['chat_completions', 'responses', 'anthropic_messages'])).toEqual([
      { provider: 'mixed', entries: ['chat', 'own-responses', 'own-messages'] },
      { provider: 'resp', entries: ['inherits-responses'] },
      { provider: 'msg', entries: ['inherits-messages'] },
    ]);
  });

  it.each([
    [
      'responses',
      [
        { provider: 'mixed', entries: ['own-responses'] },
        { provider: 'resp', entries: ['inherits-responses'] },
      ],
    ],
    [
      'anthropic_messages',
      [
        { provider: 'mixed', entries: ['own-messages'] },
        { provider: 'msg', entries: ['inherits-messages'] },
      ],
    ],
  ] as const)('offers, for a harness driving %s alone, the entries on it, own or inherited', (wire, groups) => {
    expect(offered([wire])).toEqual(groups);
  });
});

describe('fallbackChoices', () => {
  it('drops a link that no longer passes: the picked entry, another family, a duplicate', () => {
    const found = fallbackChoices(GROUPS, 'qwen-flash', [
      'qwen-flash',
      'deepseek',
      'qwen',
      'qwen',
      'off',
    ]);
    expect(found.chain.map((ref) => ref.entry.id)).toEqual(['qwen']);
  });

  it('offers nothing for a picked entry whose family is not stated', () => {
    expect(fallbackChoices(GROUPS, 'nameless', ['qwen'])).toEqual({
      family: null,
      chain: [],
      choices: [],
    });
  });
});

describe('moveLink', () => {
  it('moves a link up or down, and leaves the ends where they are', () => {
    expect(moveLink(['a', 'b', 'c'], 'c', -1)).toEqual(['a', 'c', 'b']);
    expect(moveLink(['a', 'b', 'c'], 'a', 1)).toEqual(['b', 'a', 'c']);
    expect(moveLink(['a', 'b'], 'a', -1)).toEqual(['a', 'b']);
    expect(moveLink(['a', 'b'], 'b', 1)).toEqual(['a', 'b']);
  });
});

describe('fallbackLine', () => {
  it('names each link by provider and label, in order', () => {
    expect(fallbackLine(['qwen-flash', 'qwen'], PROVIDERS)).toBe(
      'then gateway · qwen-flash, then splash · qwen',
    );
  });

  it('says nothing for no chain', () => {
    expect(fallbackLine(undefined, PROVIDERS)).toBeNull();
    expect(fallbackLine([], PROVIDERS)).toBeNull();
  });

  it('names a link no provider lists by its id', () => {
    expect(fallbackLine(['unknown-id'], PROVIDERS)).toBe('then unknown-id');
  });
});
