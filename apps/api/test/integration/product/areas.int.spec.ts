import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const { customerId, productId, repositoryId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(resetAllPorts);
const write = () => ({ customerId, opId: randomUUID() });
const path = `/api/product/products/${productId}/areas`;
async function root() {
  h.product.mapOverrides.set(repositoryId, {
    status: 'ok',
    headSha: 'before',
    messages: [],
    areas: [],
  });
  const scope = await request(h.app)
    .put(`/api/product/products/${productId}/area-repositories`)
    .set(person)
    .send({ ...write(), repositoryIds: [repositoryId] });
  expect(scope.status).toBe(200);
  const reply = await request(h.app)
    .post(path)
    .set(person)
    .send({
      ...write(),
      title: ' Payments ',
      newFunctionalArea: { repositoryId, purpose: 'Collect payments.' },
    });
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.data.id as string;
}
it('creates product areas with stable paths, replays rename and refuses nonempty deletion', async () => {
  const id = await root();
  const child = await request(h.app)
    .post(path)
    .set(person)
    .send({ ...write(), parentId: id, title: 'Refunds' });
  expect(child.status).toBe(201);
  const tree = await request(h.app)
    .get('/api/product/tree')
    .set(person)
    .query({ customerId, productId });
  expect(tree.body.data.areas).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id, title: 'Payments' }),
      expect.objectContaining({
        id: child.body.data.id,
        parentId: id,
        path: ['Payments', 'Refunds'],
      }),
    ]),
  );
  const rename = { ...write(), baseVersion: 1, title: 'Billing' };
  const renamed = await request(h.app).patch(`/api/product/areas/${id}`).set(person).send(rename);
  expect(renamed.body.data).toMatchObject({ title: 'Billing', version: 2 });
  expect(
    (await request(h.app).patch(`/api/product/areas/${id}`).set(person).send(rename)).body,
  ).toEqual(renamed.body);
  const deleted = await request(h.app)
    .delete(`/api/product/areas/${id}`)
    .set(person)
    .send({ ...write(), baseVersion: 2 });
  expect(deleted.status).toBe(409);
  expect(deleted.body.error.code).toBe('HAS_CHILDREN');
});
it('refuses foreign/missing products and parents without changing the hierarchy', async () => {
  const id = await root();
  expect(
    (
      await request(h.app)
        .post(`/api/product/products/${randomUUID()}/areas`)
        .set(person)
        .send({ ...write(), title: 'Missing' })
    ).status,
  ).toBe(404);
  expect(
    (await request(h.app).get(path).set(person).query({ customerId: randomUUID() })).status,
  ).toBe(404);
  expect(
    (
      await request(h.app)
        .patch(`/api/product/areas/${id}`)
        .set(person)
        .send({ ...write(), customerId: randomUUID(), title: 'Foreign', baseVersion: 1 })
    ).status,
  ).toBe(404);
  const foreign = await h.product.areas.create({
    ...write(),
    productId: randomUUID(),
    title: 'Foreign',
    by: 'ada',
  });
  expect(
    (
      await request(h.app)
        .post(path)
        .set(person)
        .send({ ...write(), parentId: foreign.id, title: 'Invalid' })
    ).status,
  ).toBe(404);
  expect((await h.product.areas.get(customerId, id))?.parentId).toBeNull();
});
