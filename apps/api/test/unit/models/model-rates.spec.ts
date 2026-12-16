// The model-rates service (CR-14, P2.S5): an override beats the snapshot, a clear falls back to it
// (or to nothing), one bounded override read per pricing call answers one frozen map, nothing is
// cached across calls, and a read that fails, is corrupt, is aborted or answers late is a
// failure — never an empty answer. The list is every needed, snapshot and overridden model,
// whether or not a provider row names it.

import { describe, expect, it } from 'vitest';

import type { SnapshotRateRow } from '../../../src/models/core/domain/model-rates.js';
import { ModelRatesService } from '../../../src/models/core/model-rates/model-rates.js';
import { ModelRateOverrideCorruptError } from '../../../src/models/core/ports/ModelRateOverrides.port.js';
import type { RatesSnapshotRead } from '../../../src/models/core/ports/RatesSnapshot.port.js';
import { FakeModelRateOverrides } from '../../../src/shared/core/ports/__fakes__/FakeModelRateOverrides.js';

const SOL: SnapshotRateRow = {
  model: 'gpt-6.1-sol',
  prompt: '0.000002',
  completion: '0.00001',
  cacheRead: '0.0000001',
  source: 'litellm',
  sourceModel: 'gpt-6.1-sol',
  asOf: '2026-11-03',
};
const LUNA: SnapshotRateRow = { ...SOL, model: 'gpt-6-luna', prompt: '0.0000001' };

// A read that never answers.
function hang(): Promise<void> {
  return new Promise<void>(() => {
    // never settles
  });
}

const OVERRIDE = { prompt: '0.000003', completion: '0.00002', cacheRead: null };

const SNAPSHOT: RatesSnapshotRead = { valid: true, rows: [SOL, LUNA] };

function service(
  read: RatesSnapshotRead = SNAPSHOT,
  neededModels: readonly string[] = ['gpt-6.1-sol', 'gpt-6-luna', 'grok-4.6'],
) {
  const overrides = new FakeModelRateOverrides(() => new Date('2026-11-03T10:00:00.000Z'));
  let clock = 0;
  const rates = new ModelRatesService({
    snapshot: { read: () => read },
    overrides,
    neededModels,
    now: () => clock,
  });
  return {
    rates,
    overrides,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe('ModelRatesService.ratesFor — precedence', () => {
  it('answers the override over the snapshot, the snapshot otherwise, and leaves out a model with neither', async () => {
    const { rates, overrides } = service();
    await overrides.set('gpt-6.1-sol', OVERRIDE, 'tester');
    const answer = await rates.ratesFor(['gpt-6.1-sol', 'gpt-6-luna', 'grok-4.6'], {
      timeoutMs: 1000,
    });
    if (!answer.ok) throw new Error('expected rates');
    expect(Object.fromEntries(answer.byModel)).toEqual({
      'gpt-6.1-sol': { prompt: 0.000_003, completion: 0.000_02, cacheRead: null, request: 0 },
      'gpt-6-luna': {
        prompt: 0.000_000_1,
        completion: 0.000_01,
        cacheRead: 0.000_000_1,
        request: 0,
      },
    });
  });

  it('falls back to the snapshot once the override is cleared, on the very next call', async () => {
    const { rates, overrides } = service();
    await overrides.set('gpt-6.1-sol', OVERRIDE, 'tester');
    const before = await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 1000 });
    await rates.clear('gpt-6.1-sol');
    const after = await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 1000 });
    expect(before.ok && before.byModel.get('gpt-6.1-sol')?.prompt).toBe(0.000_003);
    expect(after.ok && after.byModel.get('gpt-6.1-sol')?.prompt).toBe(0.000_002);
  });

  it('reads the overrides once per call, never caching them between calls', async () => {
    const { rates, overrides } = service();
    await rates.ratesFor(['gpt-6.1-sol', 'gpt-6-luna'], { timeoutMs: 1000 });
    expect(overrides.reads).toBe(1);
    await overrides.set('gpt-6-luna', OVERRIDE, 'tester');
    const next = await rates.ratesFor(['gpt-6.1-sol', 'gpt-6-luna'], { timeoutMs: 1000 });
    expect(overrides.reads).toBe(2);
    expect(next.ok && next.byModel.get('gpt-6-luna')?.prompt).toBe(0.000_003);
  });

  it('answers a frozen map with frozen rates', async () => {
    const { rates } = service();
    const answer = await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 1000 });
    if (!answer.ok) throw new Error('expected rates');
    expect(Object.isFrozen(answer.byModel)).toBe(true);
    expect(Object.isFrozen(answer.byModel.get('gpt-6.1-sol'))).toBe(true);
    const writable = answer.byModel as Map<string, unknown>;
    expect(() => writable.set('grok-4.6', {})).toThrow(TypeError);
    expect(() => writable.delete('gpt-6.1-sol')).toThrow(TypeError);
    expect(() => {
      writable.clear();
    }).toThrow(TypeError);
    expect([...answer.byModel.keys()]).toEqual(['gpt-6.1-sol']);
  });

  it('has no rows to answer from an invalid snapshot, so only overrides price', async () => {
    const { rates, overrides } = service({ valid: false, rows: [] });
    await overrides.set('gpt-6-luna', OVERRIDE, 'tester');
    const answer = await rates.ratesFor(['gpt-6.1-sol', 'gpt-6-luna'], { timeoutMs: 1000 });
    expect(answer.ok && [...answer.byModel.keys()]).toEqual(['gpt-6-luna']);
  });
});

describe('ModelRatesService.ratesFor — a read that cannot be used', () => {
  it('fails on a store error', async () => {
    const { rates, overrides } = service();
    overrides.beforeRead = () => Promise.reject(new Error('connection refused'));
    expect(await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 1000 })).toEqual({
      ok: false,
      reason: 'store_failed',
    });
  });

  it('fails on a corrupt row, never answering part of the batch', async () => {
    const { rates, overrides } = service();
    overrides.beforeRead = () => Promise.reject(new ModelRateOverrideCorruptError('gpt-6.1-sol'));
    expect(await rates.ratesFor(['gpt-6.1-sol', 'gpt-6-luna'], { timeoutMs: 1000 })).toEqual({
      ok: false,
      reason: 'corrupt',
    });
  });

  it('fails at once when the caller has already aborted, reading nothing', async () => {
    const { rates, overrides } = service();
    const controller = new AbortController();
    controller.abort();
    expect(
      await rates.ratesFor(['gpt-6.1-sol'], { signal: controller.signal, timeoutMs: 1000 }),
    ).toEqual({ ok: false, reason: 'aborted' });
    expect(overrides.reads).toBe(0);
  });

  it('fails when the caller aborts while the read is in flight', async () => {
    const { rates, overrides } = service();
    const controller = new AbortController();
    overrides.beforeRead = () => {
      controller.abort();
      return hang();
    };
    expect(
      await rates.ratesFor(['gpt-6.1-sol'], { signal: controller.signal, timeoutMs: 1000 }),
    ).toEqual({ ok: false, reason: 'aborted' });
  });

  it('fails on a read that hangs past its time bound', async () => {
    const { rates, overrides } = service();
    overrides.beforeRead = hang;
    expect(await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 20 })).toEqual({
      ok: false,
      reason: 'timeout',
    });
  });

  it('discards an answer that arrives whole but after its time bound', async () => {
    const { rates, overrides, advance } = service();
    overrides.beforeRead = () => {
      advance(1001);
      return Promise.resolve();
    };
    expect(await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 1000 })).toEqual({
      ok: false,
      reason: 'timeout',
    });
  });

  it('fails without reading when no time is left', async () => {
    const { rates, overrides } = service();
    expect(await rates.ratesFor(['gpt-6.1-sol'], { timeoutMs: 0 })).toEqual({
      ok: false,
      reason: 'timeout',
    });
    expect(overrides.reads).toBe(0);
  });
});

describe('ModelRatesService — the Providers page', () => {
  it('lists the union of needed, snapshot and overridden models, with origin and provenance', async () => {
    const { rates, overrides } = service(
      { valid: true, rows: [SOL, { ...LUNA, model: 'old-model' }] },
      ['gpt-6.1-sol', 'grok-4.6'],
    );
    await overrides.set('custom/model', OVERRIDE, 'tester');
    const list = await rates.list();
    expect(list.snapshotValid).toBe(true);
    expect(list.rows.map((row) => [row.model, row.origin, row.needed])).toEqual([
      ['custom/model', 'override', false],
      ['gpt-6.1-sol', 'snapshot', true],
      ['grok-4.6', 'none', true],
      ['old-model', 'snapshot', false],
    ]);
    expect(list.rows.find((row) => row.model === 'custom/model')?.override).toMatchObject({
      updatedBy: 'tester',
    });
  });

  it('answers a set with the row as it now stands, and a clear with the snapshot or nothing', async () => {
    const { rates } = service();
    const set = await rates.set('gpt-6.1-sol', OVERRIDE, 'tester');
    expect(set.existed).toBe(false);
    expect(set.row).toMatchObject({ origin: 'override', effective: OVERRIDE });
    const cleared = await rates.clear('gpt-6.1-sol');
    expect(cleared.existed).toBe(true);
    expect(cleared.row).toMatchObject({ origin: 'snapshot', override: null });
    const unavailable = await rates.clear('grok-4.6');
    expect(unavailable).toMatchObject({
      existed: false,
      row: { origin: 'none', effective: null },
    });
  });

  it('says the snapshot is invalid when it is', async () => {
    const { rates } = service({ valid: false, rows: [] });
    expect((await rates.list()).snapshotValid).toBe(false);
  });
});
