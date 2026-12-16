// The boot values (_plans/settings-registry/settings-registry.md, 1.7, 6.2): every restart-effect
// setting resolved once at global scope — a database override honoured over env and default; with
// the overrides unreadable, env and default alone and one warning, never a failed boot; a setting
// outside the boot set refused.

import { describe, expect, it, vi } from 'vitest';
import {
  defineSetting,
  type TunableSetting,
} from '../../../src/platform/core/domain/settings/setting.js';
import { readBootValues } from '../../../src/platform/core/settings/boot.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';

const INTERVAL = defineSetting({
  key: 'test-area.intervalMs',
  owner: 'test-area',
  kind: 'integer',
  description: 'A sweep interval read at boot.',
  default: 60_000,
  min: 0,
  scopes: ['global'],
  effect: 'restart',
  env: 'TEST_INTERVAL_MS',
});

const MODEL = defineSetting({
  key: 'test-area.model',
  owner: 'test-area',
  kind: 'string',
  description: 'An optional model read at boot.',
  default: null,
  scopes: ['global'],
  effect: 'restart',
  env: 'TEST_MODEL',
});

const ACT = defineSetting({
  key: 'test-area.act',
  owner: 'test-area',
  kind: 'string_list',
  description: 'A list read at boot.',
  default: [],
  scopes: ['global'],
  effect: 'restart',
  env: 'TEST_ACT',
});

const LEVEL = defineSetting({
  key: 'test-area.level',
  owner: 'test-area',
  kind: 'enum',
  description: 'Env only, read at boot.',
  default: 'info',
  options: ['debug', 'info'],
  scopes: [],
  effect: 'restart',
  env: 'TEST_LEVEL',
  envOnly: true,
});

const PER_CALL = defineSetting({
  key: 'test-area.perCall',
  owner: 'test-area',
  kind: 'integer',
  description: 'Read per call.',
  default: 24,
  min: 1,
  scopes: ['global'],
  effect: 'live',
  env: 'TEST_PER_CALL',
});

const LIST: readonly TunableSetting[] = [INTERVAL, MODEL, ACT, LEVEL, PER_CALL];

function logger() {
  return { warn: vi.fn() };
}

describe('readBootValues', () => {
  it('resolves every restart setting at global: an override over env over default', async () => {
    const env = { TEST_INTERVAL_MS: '5000', TEST_ACT: 'a, b', TEST_LEVEL: 'debug' };
    const settings = new FakeSettings({ settings: LIST, env });
    await settings.override(INTERVAL, 1000);
    await settings.override(MODEL, 'route/model');
    const log = logger();

    const boot = await readBootValues(settings, LIST, { env, log });

    expect(boot.get(INTERVAL)).toBe(1000);
    expect(boot.get(MODEL)).toBe('route/model');
    expect(boot.get(ACT)).toEqual(['a', 'b']);
    expect(boot.get(LEVEL)).toBe('debug');
    expect(log.warn).not.toHaveBeenCalled();
  });

  it('reads once: a later override does not change a boot value', async () => {
    const settings = new FakeSettings({ settings: LIST });
    const boot = await readBootValues(settings, LIST, { env: {}, log: logger() });
    await settings.override(INTERVAL, 1000);
    expect(boot.get(INTERVAL)).toBe(60_000);
  });

  it('falls back to env and default with one warning when the overrides cannot be read', async () => {
    const env = { TEST_INTERVAL_MS: '5000', TEST_MODEL: 'env/model', TEST_ACT: 'not-a-number' };
    const unreachable = {
      get: vi.fn().mockRejectedValue(new Error('database unreachable')),
    };
    const log = logger();

    const boot = await readBootValues(unreachable, LIST, { env, log });

    expect(boot.get(INTERVAL)).toBe(5000);
    expect(boot.get(MODEL)).toBe('env/model');
    expect(boot.get(ACT)).toEqual(['not-a-number']);
    expect(boot.get(LEVEL)).toBe('info');
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ settings: 4, ignored: [] }),
      'settings.boot.fallback',
    );
  });

  it('names an env value its setting refuses in the fallback warning; the default stands', async () => {
    const unreachable = { get: vi.fn().mockRejectedValue(new Error('database unreachable')) };
    const log = logger();
    const boot = await readBootValues(unreachable, LIST, {
      env: { TEST_INTERVAL_MS: '-5' },
      log,
    });
    expect(boot.get(INTERVAL)).toBe(60_000);
    expect(log.warn).toHaveBeenCalledTimes(1);
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        ignored: [{ key: INTERVAL.key, problem: expect.stringContaining('minimum') as string }],
      }),
      'settings.boot.fallback',
    );
  });

  it('refuses a setting outside the boot set', async () => {
    const settings = new FakeSettings({ settings: LIST });
    const boot = await readBootValues(settings, LIST, { env: {}, log: logger() });
    expect(() => boot.get(PER_CALL)).toThrow(/test-area\.perCall.*not read at boot/);
    const undeclared = defineSetting({ ...INTERVAL, key: 'test-area.other' });
    expect(() => boot.get(undeclared)).toThrow(/not read at boot/);
  });
});
