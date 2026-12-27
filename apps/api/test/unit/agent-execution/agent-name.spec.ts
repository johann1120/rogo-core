import { describe, expect, it } from 'vitest';

import {
  computeAgentName,
  modelWord,
} from '../../../src/agent-execution/core/domain/agent-name.js';

// The model segment of an agent's name (`core/domain/agent-name.ts`): the
// PROVIDER first, then what the model is called — the model entry's label
// (llm-provider-design D12), else the served name.
describe('modelWord', () => {
  it('keeps the provider a routed id names, so ml01 and OpenRouter never read alike', () => {
    expect(modelWord('ollama/qwen3.8:27b')).toBe('ollama-qwen3-8-27b');
    // No provider's name is matched by pattern (R13): with no label, a preset
    // id reads as its whole served name.
    expect(modelWord('openrouter/@preset/rogo-qwen3-8-flash')).toBe(
      'openrouter-preset-rogo-qwen3-8-flash',
    );
  });

  it("takes the entry's provider and label over the id", () => {
    expect(
      modelWord('splash/incoai/Qwen3.8-27B-Splash', 'incoai/Qwen3.8-27B-Splash', 'splash'),
    ).toBe('splash-incoai-qwen3-8-27b-splash');
    expect(modelWord('openrouter/@preset/rogo-x', 'x', 'openrouter')).toBe('openrouter-x');
  });

  it('adds no route word to an id that names none', () => {
    expect(modelWord('claude-sonnet-5')).toBe('sonnet-5');
  });

  // The preset's name is not a caption: it IS this word, which is why the
  // Presets page constrains its shape.
  it('uses the preset name over the id when a preset names the model', () => {
    expect(modelWord('openrouter/@preset/rogo-qwen3-8-flash', 'qwen3-8-flash')).toBe(
      'openrouter-qwen3-8-flash',
    );
  });

  it('does not repeat a route the preset name already opens with', () => {
    expect(modelWord('openrouter/@preset/rogo-x', 'openrouter-x')).toBe('openrouter-x');
    expect(modelWord('openrouter/@preset/rogo-x', 'openrouter')).toBe('openrouter');
  });
});

describe('computeAgentName', () => {
  const dsh = {
    type: 'model',
    harness: 'dsh',
    mode: 'headless',
    effort: 'high',
  };

  it('names the preset, so renaming the preset renames the agent', () => {
    expect(
      computeAgentName({
        ...dsh,
        model: 'openrouter/@preset/rogo-deepseek-v4-flash',
        modelLabel: 'deepseek-v4-flash',
      }),
    ).toBe('dsh-headless-openrouter-deepseek-v4-flash-high');
  });

  // No preset names the id — the word falls back to the id itself rather than
  // the agent losing a model segment.
  it('falls back to the model id when no preset names it', () => {
    expect(computeAgentName({ ...dsh, model: 'ollama/qwen3.8:27b', modelLabel: null })).toBe(
      'dsh-headless-ollama-qwen3-8-27b-high',
    );
    expect(computeAgentName({ ...dsh, model: 'ollama/qwen3.8:27b' })).toBe(
      'dsh-headless-ollama-qwen3-8-27b-high',
    );
  });

  it('says fast after the effort, and nothing when the agent runs at the standard speed', () => {
    const codex = {
      type: 'model',
      harness: 'codex',
      mode: 'headless',
      model: 'gpt-6.3-astra',
      effort: 'medium',
    };
    expect(computeAgentName({ ...codex, fast: true })).toBe(
      'codex-headless-gpt-6-3-astra-medium-fast',
    );
    expect(computeAgentName({ ...codex, fast: false })).toBe('codex-headless-gpt-6-3-astra-medium');
    expect(computeAgentName(codex)).toBe('codex-headless-gpt-6-3-astra-medium');
  });

  it('the three kinds that run no model are named after their type', () => {
    const noModel = { harness: 'none', model: null, mode: null, effort: null };
    expect(computeAgentName({ ...noModel, type: 'human' })).toBe('human');
    expect(computeAgentName({ ...noModel, type: 'system' })).toBe('system');
    expect(computeAgentName({ ...noModel, type: 'null' })).toBe('null');
  });
});
