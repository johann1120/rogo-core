// The model-rates routes (CR-14, P2.S5): `/api/providers/model-rates` lists every needed,
// snapshot and overridden model whether or not a provider row names it; a save is a complete
// upsert under the verified actor, never a name the body brings; a clear is idempotent and falls
// back to the snapshot or to nothing; an id with slashes travels in the body and the query; a body
// that does not parse is a 400 with nothing written; a store that fails is a 500; a caller with no
// identity is a 401 and a System is refused. The real service runs over the in-memory store.

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import * as logger from '../../src/logger.js';
import type { SnapshotRateRow } from '../../src/models/core/domain/model-rates.js';
import { ModelRatesService } from '../../src/models/core/model-rates/model-rates.js';
import {
  registerModelRates,
  resetModelRates,
} from '../../src/models/core/ports/ModelRates.port.js';
import { authJwtMiddleware } from '../../src/platform/features/middleware/auth.js';
import { buildExpressApp } from '../../src/server.js';
import { FakeModelRateOverrides } from '../../src/shared/core/ports/__fakes__/FakeModelRateOverrides.js';
import { onLoopback } from '../_helpers/loopback.js';
import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const SYSTEM = { 'x-test-user': 'pm-client@clients' };
const PATH = '/api/providers/model-rates';

const LUNA: SnapshotRateRow = {
  model: 'gpt-6-luna',
  prompt: '0.0000001',
  completion: '0.0000005',
  cacheRead: '0.00000001',
  source: 'litellm',
  sourceModel: 'gpt-6-luna',
  asOf: '2026-11-03',
};

const BODY = {
  model: 'gpt-6-luna',
  prompt: '0.000003',
  completion: '0.000015',
  cacheRead: null,
};

interface RowBody {
  model: string;
  unit: string;
  origin: string;
  effective: { prompt: string; completion: string; cacheRead: string | null } | null;
  snapshot: { source: string; asOf: string } | null;
  override: { updatedBy: string; updatedAt: string; cacheRead: string | null } | null;
  needed: boolean;
}

// The app as it runs, behind the real token check: a caller with no token is refused.
function verified() {
  return request(onLoopback(buildExpressApp({ authMiddleware: authJwtMiddleware })));
}

describe('/api/providers/model-rates', () => {
  let harness: TestHarness;
  let overrides: FakeModelRateOverrides;
  const api = () => request(harness.app);

  beforeEach(() => {
    harness = buildTestApp();
    overrides = new FakeModelRateOverrides(() => new Date('2026-11-03T10:00:00.000Z'));
    registerModelRates(
      new ModelRatesService({
        snapshot: { read: () => ({ valid: true, rows: [LUNA] }) },
        overrides,
        neededModels: ['gpt-6-luna', 'grok-4.6'],
      }),
    );
  });
  afterEach(() => {
    resetModelRates();
    resetAllPorts();
    vi.restoreAllMocks();
  });

  async function list(): Promise<RowBody[]> {
    const res = await api().get(PATH).set(auth);
    expect(res.status).toBe(200);
    return res.body.data as RowBody[];
  }

  it('lists every needed and snapshot model with no provider row, in USD per token', async () => {
    const res = await api().get(PATH).set(auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ unit: 'usd_per_token', snapshotValid: true });
    expect((res.body.data as RowBody[]).map((row) => [row.model, row.origin, row.needed])).toEqual([
      ['gpt-6-luna', 'snapshot', true],
      ['grok-4.6', 'none', true],
    ]);
    expect((res.body.data as RowBody[])[0]).toMatchObject({
      unit: 'usd_per_token',
      effective: { prompt: '0.0000001', completion: '0.0000005', cacheRead: '0.00000001' },
      snapshot: { source: 'litellm', asOf: '2026-11-03' },
      override: null,
    });
  });

  it('saves a complete override under the verified actor, and lists it as the effective rate', async () => {
    const info = vi.fn();
    vi.spyOn(logger, 'getLogger').mockReturnValue({
      info,
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as ReturnType<typeof logger.getLogger>);
    const res = await api().put(PATH).set(auth).send(BODY);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      model: 'gpt-6-luna',
      origin: 'override',
      effective: { prompt: '0.000003', completion: '0.000015', cacheRead: null },
      override: { updatedBy: 'tester', updatedAt: '2026-11-03T10:00:00.000Z', cacheRead: null },
    });
    expect(overrides.rows.get('gpt-6-luna')?.updatedBy).toBe('tester');
    expect((await list()).find((row) => row.model === 'gpt-6-luna')?.origin).toBe('override');
    expect(info).toHaveBeenCalledWith(
      { existed: false, durationMs: expect.any(Number) as number },
      'models.rate_override.set',
    );
  });

  it('keeps one row through a repeated save', async () => {
    await api().put(PATH).set(auth).send(BODY);
    const again = await api()
      .put(PATH)
      .set(auth)
      .send({ ...BODY, prompt: '0.000004' });
    expect(again.status).toBe(200);
    expect(overrides.rows.size).toBe(1);
    expect(overrides.rows.get('gpt-6-luna')?.prompt).toBe('0.000004');
  });

  it('clears twice: back to the snapshot, then a no-op, each a 200', async () => {
    await api().put(PATH).set(auth).send(BODY);
    const first = await api().delete(PATH).query({ model: 'gpt-6-luna' }).set(auth);
    expect(first.status).toBe(200);
    expect(first.body.data).toMatchObject({ origin: 'snapshot', override: null });
    const second = await api().delete(PATH).query({ model: 'gpt-6-luna' }).set(auth);
    expect(second.status).toBe(200);
    expect(second.body.data).toMatchObject({ origin: 'snapshot', override: null });
    const none = await api().delete(PATH).query({ model: 'grok-4.6' }).set(auth);
    expect(none.body.data).toMatchObject({ origin: 'none', effective: null });
  });

  // Formerly model-rate-overrides.contract.e2e (plan 3.3): what the store says it found — a
  // repeated save found the row, a second clear found none — and the next read seeing the last
  // write, by whoever made it.
  it('a repeated save finds its row and the next read sees the last one; a second clear finds none', async () => {
    const info = vi.fn();
    vi.spyOn(logger, 'getLogger').mockReturnValue({
      info,
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    } as unknown as ReturnType<typeof logger.getLogger>);
    const said = (line: string) =>
      info.mock.calls
        .filter(([, message]) => message === line)
        .map(([fields]) => (fields as { existed: boolean }).existed);

    await api().put(PATH).set(auth).send(BODY);
    const again = await api()
      .put(PATH)
      .set({ 'x-test-user': 'second' })
      .send({ ...BODY, prompt: '0.000004' });
    expect(again.status).toBe(200);
    expect(said('models.rate_override.set')).toEqual([false, true]);
    expect(overrides.rows.size).toBe(1);
    expect((await list()).find((row) => row.model === 'gpt-6-luna')).toMatchObject({
      origin: 'override',
      effective: { prompt: '0.000004' },
      override: { updatedBy: 'second' },
    });

    await api().delete(PATH).query({ model: 'gpt-6-luna' }).set(auth);
    await api().delete(PATH).query({ model: 'gpt-6-luna' }).set(auth);
    expect(said('models.rate_override.cleared')).toEqual([true, false]);
    expect(overrides.rows.has('gpt-6-luna')).toBe(false);
  });

  it('takes a model id with slashes in the body and in an encoded query', async () => {
    const id = 'openrouter/x-ai/grok-4.6';
    expect(
      (
        await api()
          .put(PATH)
          .set(auth)
          .send({ ...BODY, model: id })
      ).status,
    ).toBe(200);
    expect((await list()).map((row) => row.model)).toContain(id);
    const cleared = await api()
      .delete(`${PATH}?model=${encodeURIComponent(id)}`)
      .set(auth);
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ model: id, origin: 'none' });
    expect(overrides.rows.has(id)).toBe(false);
  });

  const badBodies: [string, object][] = [
    ['a number for a rate', { ...BODY, prompt: 0.000_003 }],
    ['an exponent', { ...BODY, completion: '1.5e-5' }],
    ['more than 12 decimals', { ...BODY, prompt: '0.0000000000001' }],
    ['a rate over 1000', { ...BODY, prompt: '1000.5' }],
    [
      'a missing cache read',
      { model: BODY.model, prompt: BODY.prompt, completion: BODY.completion },
    ],
    ['an editor the caller names', { ...BODY, updatedBy: 'someone-else' }],
    ['a time the caller names', { ...BODY, updatedAt: '2020-01-01T00:00:00.000Z' }],
    ['an empty model id', { ...BODY, model: '' }],
  ];
  for (const [what, body] of badBodies) {
    it(`refuses ${what}: 400, nothing written`, async () => {
      const res = await api().put(PATH).set(auth).send(body);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      expect(overrides.rows.size).toBe(0);
    });
  }

  it('refuses a clear with no model or an extra field: 400', async () => {
    expect((await api().delete(PATH).set(auth)).status).toBe(400);
    expect((await api().delete(PATH).query({ model: 'a', by: 'x' }).set(auth)).status).toBe(400);
  });

  it('answers 500 when the store fails, with nothing written', async () => {
    overrides.failWrites = new Error('connection terminated');
    expect((await api().put(PATH).set(auth).send(BODY)).status).toBe(500);
    expect((await api().delete(PATH).query({ model: 'gpt-6-luna' }).set(auth)).status).toBe(500);
    expect(overrides.rows.size).toBe(0);
  });

  it('refuses a caller with no identity (401) and every System (403), reading or writing', async () => {
    expect((await verified().get(PATH)).status).toBe(401);
    expect((await verified().put(PATH).send(BODY)).status).toBe(401);
    expect((await api().get(PATH).set(SYSTEM)).status).toBe(403);
    expect((await api().put(PATH).set(SYSTEM).send(BODY)).status).toBe(403);
    expect((await api().delete(PATH).query({ model: 'gpt-6-luna' }).set(SYSTEM)).status).toBe(403);
    expect(overrides.rows.size).toBe(0);
  });
});
