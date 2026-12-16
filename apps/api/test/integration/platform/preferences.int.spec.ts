import { randomUUID } from 'node:crypto';
import { DEFAULT_PREFERENCES } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, resetAllPorts, type TestHarness } from '../_setup.js';

let h: TestHarness;
const person = { 'x-test-user': 'auth0|ada' };
beforeEach(() => {
  h = buildTestApp();
});
afterEach(resetAllPorts);
describe('Per-person preferences routes', () => {
  it('returns defaults and stores settings for the person, with replay before a later version', async () => {
    const path = '/api/me/preferences/delivery.filters';
    const initial = await request(h.app).get(path).set(person);
    expect(initial.status).toBe(200);
    expect(initial.body.data).toMatchObject({
      key: 'delivery.filters',
      version: 0,
      value: DEFAULT_PREFERENCES['delivery.filters'],
    });
    const input = {
      opId: randomUUID(),
      baseVersion: 0,
      value: { ...DEFAULT_PREFERENCES['delivery.filters'], search: 'mine' },
    };
    const first = await request(h.app).put(path).set(person).send(input);
    expect(first.status).toBe(200);
    const later = await request(h.app)
      .put(path)
      .set(person)
      .send({ ...input, opId: randomUUID(), value: { ...input.value, search: 'newer' } });
    expect(later.body.data.version).toBe(2);
    expect((await request(h.app).put(path).set(person).send(input)).body.data).toEqual(
      first.body.data,
    );
    expect((await request(h.app).get(path).set(person)).body.data).toEqual(later.body.data);
    expect(
      (await request(h.app).get(path).set({ 'x-test-user': 'auth0|other' })).body.data.version,
    ).toBe(0);
  });
  it('rejects unknown keys and malformed values, and detects opId reuse across preference keys', async () => {
    expect((await request(h.app).get('/api/me/preferences/unknown').set(person)).status).toBe(422);
    const invalid = await request(h.app)
      .put('/api/me/preferences/product.tree')
      .set(person)
      .send({ opId: randomUUID(), baseVersion: 0, value: { show: 'impossible' } });
    expect(invalid.status).toBe(422);
    const opId = randomUUID();
    await request(h.app)
      .put('/api/me/preferences/product.seen')
      .set(person)
      .send({ opId, baseVersion: 0, value: {} });
    const mismatch = await request(h.app)
      .put('/api/me/preferences/product.tree')
      .set(person)
      .send({ opId, baseVersion: 0, value: DEFAULT_PREFERENCES['product.tree'] });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('OP_MISMATCH');
  });
  it('merges last-seen marks monotonically from stale devices', async () => {
    const path = '/api/me/preferences/product.seen';
    await request(h.app)
      .put(path)
      .set(person)
      .send({
        opId: randomUUID(),
        baseVersion: 0,
        value: { 'feature:one': '2026-11-11T10:00:00.100Z' },
      });
    const next = await request(h.app)
      .put(path)
      .set(person)
      .send({
        opId: randomUUID(),
        baseVersion: 0,
        value: { 'feature:one': '2026-11-11T10:00:00Z', 'idea:two': '2026-11-12T10:00:00Z' },
      });
    expect(next.body.data.value).toEqual({
      'feature:one': '2026-11-11T10:00:00.100Z',
      'idea:two': '2026-11-12T10:00:00Z',
    });
  });
});
