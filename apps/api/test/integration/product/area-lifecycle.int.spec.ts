import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const { customerId, productId, projectId, clientId, repositoryId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
const op = () => ({ customerId, opId: randomUUID() });
let h: TestHarness;
let rootId: string;
beforeEach(async () => {
  h = buildTestApp();
  h.product.mapOverrides.set(repositoryId, {
    status: 'ok',
    headSha: 'before',
    areas: [],
    messages: [],
  });
  await h.product.mappings.selectRepositories({
    ...op(),
    productId,
    repositoryIds: [repositoryId],
    by: 'ada',
  });
  const root = await h.product.synchronization.create({
    ...op(),
    productId,
    title: 'Root',
    newFunctionalArea: { repositoryId, purpose: 'Root fixture scope.' },
    by: 'ada',
  });
  rootId = root.id;
});
afterEach(resetAllPorts);
async function create(title = 'Show model comparison') {
  const response = await request(h.app)
    .post(`/api/product/products/${productId}/areas`)
    .set(person)
    .send({ ...op(), parentId: rootId, title });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data as { id: string; version: number };
}
async function anotherParent() {
  const parent = await h.product.synchronization.create({
    ...op(),
    productId,
    title: 'Another parent',
    newFunctionalArea: { repositoryId, purpose: 'Another fixture scope.' },
    by: 'ada',
  });
  return parent.id;
}

describe('Product area lifecycle preservation', () => {
  it('creates in the customer product, trims the title, and refuses a missing or foreign parent', async () => {
    const area = await create('  An area  ');
    const read = await request(h.app)
      .get(`/api/product/areas/${area.id}`)
      .set(person)
      .query({ customerId });
    expect(read.body.data).toMatchObject({
      title: 'An area',
      productId,
      projectId: null,
      parentId: rootId,
      archivedAt: null,
      version: 1,
    });
    const missing = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send({ ...op(), parentId: randomUUID(), title: 'Missing' });
    expect(missing.status).toBe(404);
    const foreign = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send({ ...op(), customerId: randomUUID(), parentId: rootId, title: 'Foreign' });
    expect(foreign.status).toBe(404);
    const empty = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send({ ...op(), parentId: rootId, title: ' ' });
    expect(empty.status).toBe(400);
  });
  it('renames, moves, archives and restores with monotonic versions and archived filtering', async () => {
    const area = await create();
    const parentId = await anotherParent();
    const renamed = await request(h.app)
      .patch(`/api/product/areas/${area.id}`)
      .set(person)
      .send({ ...op(), baseVersion: 1, title: 'Renamed' });
    expect(renamed.body.data).toMatchObject({ title: 'Renamed', version: 2 });
    const moved = await request(h.app)
      .put(`/api/product/areas/${area.id}/parent`)
      .set(person)
      .send({ ...op(), baseVersion: 2, parentId });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body.data).toMatchObject({ parentId, productId, version: 3 });
    const archived = await request(h.app)
      .put(`/api/product/areas/${area.id}/archive`)
      .set(person)
      .send({ ...op(), baseVersion: 3, archived: true });
    expect(archived.body.data).toMatchObject({ archivedAt: expect.any(String), version: 4 });
    const complete = await request(h.app)
      .get(`/api/product/products/${productId}/areas`)
      .set(person)
      .query({ customerId });
    expect(complete.body.data).toContainEqual(
      expect.objectContaining({ id: area.id, archivedAt: archived.body.data.archivedAt }),
    );
    const restored = await request(h.app)
      .put(`/api/product/areas/${area.id}/archive`)
      .set(person)
      .send({ ...op(), baseVersion: 4, archived: false });
    expect(restored.body.data).toMatchObject({ archivedAt: null, version: 5 });
  });
  it('checks replay before stale or parent resolution, including a create retried after deletion', async () => {
    const input = { ...op(), parentId: rootId, title: 'Replay' };
    const first = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send(input);
    const id = first.body.data.id as string;
    const edit = { ...op(), baseVersion: 1, title: 'Renamed' };
    const moved = await request(h.app).patch(`/api/product/areas/${id}`).set(person).send(edit);
    expect(moved.status).toBe(200);
    expect(
      (await request(h.app).patch(`/api/product/areas/${id}`).set(person).send(edit)).body.data,
    ).toEqual(moved.body.data);
    const mismatch = await request(h.app)
      .patch(`/api/product/areas/${id}`)
      .set(person)
      .send({ ...edit, title: 'Different' });
    expect(mismatch.body.error.code).toBe('OP_MISMATCH');
    const remove = { ...op(), baseVersion: 2 };
    const deleted = await request(h.app)
      .delete(`/api/product/areas/${id}`)
      .set(person)
      .send(remove);
    expect(deleted.status).toBe(200);
    expect(
      (await request(h.app).delete(`/api/product/areas/${id}`).set(person).send(remove)).body.data,
    ).toEqual(deleted.body.data);
    // Simulate a now-missing original parent: the completed receipt precedes fresh resolution.
    h.product.memory.state.areas.delete(rootId);
    expect(
      (
        await request(h.app)
          .post(`/api/product/products/${productId}/areas`)
          .set(person)
          .send(input)
      ).body.data,
    ).toEqual(first.body.data);
    const reused = await request(h.app)
      .post(`/api/product/products/${productId}/areas`)
      .set(person)
      .send({ ...input, title: 'Different' });
    expect(reused.body.error.code).toBe('OP_MISMATCH');
  });
  it('refuses stale versions and hides another customer on reads and every mutation', async () => {
    const area = await create();
    const path = `/api/product/areas/${area.id}`;
    const stale = await request(h.app)
      .patch(path)
      .set(person)
      .send({ ...op(), title: 'Stale', baseVersion: 0 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE');
    const other = randomUUID();
    expect((await request(h.app).get(path).set(person).query({ customerId: other })).status).toBe(
      404,
    );
    expect(
      (
        await request(h.app)
          .patch(path)
          .set(person)
          .send({ ...op(), customerId: other, title: 'Wrong', baseVersion: 1 })
      ).status,
    ).toBe(404);
    expect(
      (
        await request(h.app)
          .delete(path)
          .set(person)
          .send({ ...op(), customerId: other, baseVersion: 1 })
      ).status,
    ).toBe(404);
  });
  it('refuses delete with a live work item and repairs its link after the work item is deleted', async () => {
    const area = await create();
    const created = await request(h.app)
      .post('/api/work-items')
      .set(person)
      .send({
        clientId,
        customerId,
        kind: 'bug',
        projectIds: [projectId],
        title: 'Login fails',
        description: 'It fails',
        expected: 'It succeeds',
      });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const workItemId = created.body.data.id as string;
    await h.product.links.replaceAreas({
      ...op(),
      by: 'auth0|ada',
      workItemId,
      productId,
      projectId,
      areaIds: [area.id],
      baseVersion: 0,
    });
    const blocked = await request(h.app)
      .delete(`/api/product/areas/${area.id}`)
      .set(person)
      .send({ ...op(), baseVersion: 1 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('HAS_WORK_ITEMS');
    const removed = await request(h.app)
      .delete(`/api/work-items/${workItemId}`)
      .set(person)
      .query({ customerId });
    expect(removed.status, JSON.stringify(removed.body)).toBe(204);
    const deleted = await request(h.app)
      .delete(`/api/product/areas/${area.id}`)
      .set(person)
      .send({ ...op(), baseVersion: 1 });
    expect(deleted.status, JSON.stringify(deleted.body)).toBe(200);
    expect((await h.product.links.getAreas(customerId, workItemId))?.areaIds).toEqual([]);
  });
  it('repairs a dangling link on an ordinary area read and keeps its version tombstone', async () => {
    const area = await create();
    const workItemId = randomUUID();
    await h.product.links.replaceAreas({
      ...op(),
      by: 'auth0|ada',
      workItemId,
      productId,
      projectId,
      areaIds: [area.id],
      baseVersion: 0,
    });
    const read = await request(h.app)
      .get(`/api/product/subjects/area/${area.id}`)
      .set(person)
      .query({ customerId });
    expect(read.status).toBe(200);
    expect(await h.product.links.getAreas(customerId, workItemId)).toMatchObject({
      areaIds: [],
      version: 2,
    });
  });
  it('removes description history and notes atomically, queuing attachment-owner unlinks', async () => {
    const area = await create();
    const subject = { kind: 'area' as const, id: area.id };
    await h.product.descriptions.write({
      ...op(),
      by: 'auth0|ada',
      subject,
      body: 'Describe it',
      baseRevision: 0,
      source: 'person',
      sourceNoteIds: [],
    });
    await h.product.notes.add({ ...op(), by: 'auth0|ada', subject, body: 'A note' });
    const deleted = await request(h.app)
      .delete(`/api/product/areas/${area.id}`)
      .set(person)
      .send({ ...op(), baseVersion: 1 });
    expect(deleted.status).toBe(200);
    expect(await h.product.descriptions.get(customerId, subject)).toBeNull();
    expect(await h.product.descriptions.revisions(customerId, subject)).toEqual([]);
    expect(await h.product.notes.list(customerId, subject)).toEqual([]);
    expect(
      (await h.product.ops.pending(100)).map((row) => ({ op: row.op, fromKind: row.fromKind })),
    ).toEqual(
      expect.arrayContaining([
        { op: 'unlink', fromKind: 'area' },
        { op: 'unlink', fromKind: 'description_revision' },
      ]),
    );
  });
});
