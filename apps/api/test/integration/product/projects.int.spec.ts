import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, expect, it, vi } from 'vitest';
import { getRealtimeBroadcaster } from '../../../src/shared/core/ports/RealtimeBroadcaster.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../_setup.js';

afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
it('creates and renames through the live port and directory, with receipts and scope', async () => {
  const h = buildTestApp();
  const changed = vi.spyOn(getRealtimeBroadcaster(), 'broadcastToCustomer');
  const person = { 'x-test-user': 'auth0|ada' };
  const input = {
    customerId: TEST_IDS.customerId,
    productId: TEST_IDS.productId,
    name: 'A new project',
    opId: randomUUID(),
  };
  const created = await request(h.app).post('/api/product/projects').set(person).send(input);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const id = created.body.data.id as string;
  expect(
    (await h.orgDirectory.products(TEST_IDS.customerId))
      .flatMap((p) => p.projects)
      .some((p) => p.id === id),
  ).toBe(true);
  const rename = await request(h.app)
    .patch(`/api/product/projects/${id}`)
    .set(person)
    .send({ customerId: input.customerId, name: 'Renamed', baseVersion: 1, opId: randomUUID() });
  expect(rename.status).toBe(200);
  expect(changed).toHaveBeenCalledWith(TEST_IDS.customerId, 'product.changed', {
    customerId: TEST_IDS.customerId,
  });
  expect(rename.body.data.version).toBe(2);
  expect(
    (await h.orgDirectory.products(TEST_IDS.customerId))
      .flatMap((p) => p.projects)
      .find((p) => p.id === id)?.name,
  ).toBe('Renamed');
  const replay = await request(h.app).post('/api/product/projects').set(person).send(input);
  expect(replay.body.data).toEqual(created.body.data);
  const foreign = await request(h.app)
    .post('/api/product/projects')
    .set(person)
    .send({ ...input, customerId: randomUUID(), opId: randomUUID() });
  expect(foreign.status).toBe(404);
});
