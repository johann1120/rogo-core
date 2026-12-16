// The preset version a run starts under (llm-provider-design D8, plan 3.3):
// read through the kind's preset API, kept 30 s like the registry's rows, and
// null for a route that is no preset or that this box holds no key for.

import { describe, expect, it, vi } from 'vitest';

import type { ModelEntryRecord } from '../../../src/models/core/domain/providers/provider.js';
import type { ModelRoute } from '../../../src/models/core/domain/providers/route.js';
import { PresetApiError } from '../../../src/models/core/ports/ProviderPresets.port.js';
import { CachingPresetVersions } from '../../../src/models/infrastructure/providers/preset-versions.js';
import { routeThrough } from '../../_helpers/acp/routes.js';

const ENTRY: ModelEntryRecord = {
  id: 'e-preset',
  providerId: 'openrouter',
  servedName: '@preset/rogo-qwen3-8-flash',
  label: 'qwen3-8-flash',
  family: 'qwen',
  contextWindow: null,
  levels: [],
  wire: null,
  preset: { slug: 'rogo-qwen3-8-flash', models: ['qwen/qwen3.8-flash'], parameters: {} },
  settings: {},
  supportedSettings: null,
  disabled: false,
};

const PRESET_ROUTE: ModelRoute = {
  ...routeThrough('openrouter', 'openrouter/@preset/rogo-qwen3-8-flash'),
  kind: 'openrouter',
  keyed: true,
  entry: ENTRY,
};

function setup(keySet = true) {
  let at = 0;
  let reads = 0;
  const designated = vi.fn((_provider: unknown, _slug: string) => {
    reads += 1;
    return Promise.resolve({
      versionId: `v-${String(reads)}`,
      version: reads,
      config: {},
      systemPrompt: null,
    });
  });
  const versions = new CachingPresetVersions({
    presetsFor: (kind) =>
      kind === 'openrouter' ? { designated, keySet: () => keySet } : undefined,
    now: () => at,
  });
  return {
    designated,
    versions,
    tick: (ms: number) => {
      at += ms;
    },
  };
}

describe('the preset version a run starts under', () => {
  it('is the designated version, asked once in 30 s and again after', async () => {
    const { designated, versions, tick } = setup();

    expect(await versions.of(PRESET_ROUTE)).toBe('v-1');
    tick(29_000);
    expect(await versions.of(PRESET_ROUTE)).toBe('v-1');
    tick(2000);
    expect(await versions.of(PRESET_ROUTE)).toBe('v-2');
    expect(designated).toHaveBeenCalledTimes(2);
    expect(designated.mock.calls[0]?.[0]).toEqual({
      id: 'openrouter',
      keyed: true,
      baseURL: PRESET_ROUTE.baseURL,
    });
    expect(designated.mock.calls[0]?.[1]).toBe('rogo-qwen3-8-flash');
  });

  it('is none for an entry that is no preset, a kind without presets, or no key here', async () => {
    const { designated, versions } = setup();
    const plain = { ...PRESET_ROUTE, entry: { ...ENTRY, preset: null } };
    const otherKind = { ...PRESET_ROUTE, kind: 'openai_compatible' as const };

    expect(await versions.of(plain)).toBeNull();
    expect(await versions.of(otherKind)).toBeNull();
    expect(await setup(false).versions.of(PRESET_ROUTE)).toBeNull();
    expect(designated).not.toHaveBeenCalled();
  });

  it('keeps no failed read: the next run asks again', async () => {
    const { designated, versions } = setup();
    designated.mockRejectedValueOnce(
      new PresetApiError('https://x/presets/a', 'GET answered 503.', 503, 'server_error'),
    );

    await expect(versions.of(PRESET_ROUTE)).rejects.toThrow('503');
    expect(await versions.of(PRESET_ROUTE)).toBe('v-1');
    expect(designated).toHaveBeenCalledTimes(2);
  });
});
