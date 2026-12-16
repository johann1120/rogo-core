// A preset as the entry dialog edits it (llm-provider-design D8, D15): the slug and its served
// name, the chain (one to ten models, in order, none twice), and parameters that are never the
// chain's own `model`/`models` — the schema's refusals, said under the part they are about.

import { describe, expect, it } from 'vitest';

import {
  addToChain,
  moveInChain,
  type PresetDraft,
  presetDraftOf,
  readPreset,
  samePreset,
} from './preset';

const DRAFT: PresetDraft = {
  slug: 'rogo-qwen3-8-flash',
  models: ['qwen/qwen3.8-flash', 'qwen/qwen3.8-plus'],
  parameters: '',
};

describe('readPreset', () => {
  it('reads the slug, the chain in order and the parameters', () => {
    expect(readPreset({ ...DRAFT, parameters: '{ "temperature": 0.2 }' })).toEqual({
      ok: true,
      preset: {
        slug: 'rogo-qwen3-8-flash',
        models: ['qwen/qwen3.8-flash', 'qwen/qwen3.8-plus'],
        parameters: { temperature: 0.2 },
      },
    });
  });

  it('says what is wrong with the slug, the chain and the parameters, each under its own', () => {
    const read = readPreset({ slug: 'Rogo Qwen', models: [], parameters: '[1]' });
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems.slug).toBe('Lowercase letters, digits and single dashes.');
    expect(read.problems.chain).toBe('Add the model asked for.');
    expect(read.problems.parameters).toMatch(/^Write an object/);
  });

  it('asks for a slug, and for at most ten models', () => {
    const read = readPreset({
      slug: ' ',
      models: Array.from({ length: 11 }, (_, i) => `m/${String(i)}`),
      parameters: '',
    });
    expect(read.ok).toBe(false);
    if (read.ok) return;
    expect(read.problems.slug).toBe('Name the preset.');
    expect(read.problems.chain).toBe('At most 10 models.');
  });

  // The chain is the chain's: parameters never carry `model` or `models` (the schema's refine).
  it('refuses parameters that name the chain', () => {
    for (const owned of ['model', 'models']) {
      const read = readPreset({ ...DRAFT, parameters: JSON.stringify({ [owned]: 'x' }) });
      expect(read.ok).toBe(false);
      if (read.ok) continue;
      expect(read.problems.parameters).toBe('model and models are the chain.');
    }
  });
});

describe('the served name, the draft and sameness', () => {
  it('prints parameters for the textarea, and leaves none blank', () => {
    expect(
      presetDraftOf({ slug: 's', models: ['a'], parameters: { temperature: 0.2 } }).parameters,
    ).toBe('{\n  "temperature": 0.2\n}');
    expect(presetDraftOf({ slug: 's', models: ['a'], parameters: {} }).parameters).toBe('');
  });

  it('counts the chain’s order, and not the parameters’ key order', () => {
    const a = { slug: 's', models: ['a', 'b'], parameters: { x: 1, y: 2 } };
    expect(samePreset(a, { ...a, parameters: { y: 2, x: 1 } })).toBe(true);
    expect(samePreset(a, { ...a, models: ['b', 'a'] })).toBe(false);
  });
});

describe('the chain', () => {
  it('adds a model at the end, never twice and never past ten', () => {
    expect(addToChain(['a'], ' b ')).toEqual(['a', 'b']);
    expect(addToChain(['a'], 'a')).toEqual(['a']);
    const full = Array.from({ length: 10 }, (_, i) => String(i));
    expect(addToChain(full, 'x')).toEqual(full);
  });

  it('moves a model up or down, and leaves the ends where they are', () => {
    expect(moveInChain(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b']);
    expect(moveInChain(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveInChain(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
  });
});
