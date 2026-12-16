import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

function url(cr?: string): string {
  const base = `/api/activity-assignments/resolve/${TEST_IDS.repositoryId}/developer`;
  return cr === undefined ? base : `${base}?changeRequestId=${cr}`;
}

// Resolver precedence: change_request > repository > customer > client > global.
describe('GET /api/activity-assignments/resolve/:repositoryId/:activityType', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('falls back to global when nothing scoped', async () => {
    const res = await request(harness.app).get(url()).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.resolvedFrom).toBe('global');
  });

  it('client scope beats global', async () => {
    await upsert(harness, 'client', TEST_IDS.clientId);
    const res = await request(harness.app).get(url()).set(auth);
    expect(res.body.data.resolvedFrom).toBe('client');
  });

  it('customer scope beats client', async () => {
    await upsert(harness, 'client', TEST_IDS.clientId);
    await upsert(harness, 'customer', TEST_IDS.customerId);
    const res = await request(harness.app).get(url()).set(auth);
    expect(res.body.data.resolvedFrom).toBe('customer');
  });

  it('repository scope beats customer', async () => {
    await upsert(harness, 'customer', TEST_IDS.customerId);
    await upsert(harness, 'repository', TEST_IDS.repositoryId);
    const res = await request(harness.app).get(url()).set(auth);
    expect(res.body.data.resolvedFrom).toBe('repository');
  });

  it('change_request scope beats repository when CR id is supplied', async () => {
    const cr = '00000000-0000-4000-8000-bbbbbbbbbbbb';
    await upsert(harness, 'repository', TEST_IDS.repositoryId);
    await upsert(harness, 'change_request', cr);
    const res = await request(harness.app).get(url(cr)).set(auth);
    expect(res.body.data.resolvedFrom).toBe('change_request');
  });

  it('change_request scope is ignored when CR id is NOT supplied', async () => {
    const cr = '00000000-0000-4000-8000-cccccccccccc';
    await upsert(harness, 'change_request', cr);
    const res = await request(harness.app).get(url()).set(auth);
    expect(res.body.data.resolvedFrom).toBe('global');
  });

  it('returns null when no assignment exists at any level', async () => {
    // Wipe the seeded global assignment for `developer`.
    const global = [...harness.store.activityAgents.values()].find(
      (a) => a.activityType === 'developer' && a.scopeLevel === 'global',
    );
    if (global) harness.store.activityAgents.delete(global.id);

    const res = await request(harness.app).get(url()).set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toBeNull();
  });

  it('404s on unknown repository', async () => {
    const res = await request(harness.app)
      .get('/api/activity-assignments/resolve/00000000-0000-4000-8000-999999999999/developer')
      .set(auth);
    expect(res.status).toBe(404);
  });
});

async function upsert(
  harness: TestHarness,
  scopeLevel: 'client' | 'customer' | 'repository' | 'change_request',
  scopeId: string,
): Promise<void> {
  await request(harness.app).put('/api/activity-assignments').set(auth).send({
    activityType: 'developer',
    agentId: TEST_IDS.nullAgentId,
    scopeLevel,
    scopeId,
  });
}
