import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Area } from '../../../src/product/core/domain/types.js';
import { convertedAttachmentSource } from '../../../src/product/core/ideas/convert.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const { customerId, productId, projectId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
const op = () => ({ customerId, opId: randomUUID() });
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(resetAllPorts);
async function create(title = 'An idea') {
  const response = await request(h.app)
    .post('/api/product/ideas')
    .set(person)
    .send({ ...op(), projectId, title });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return response.body.data as { id: string; version: number };
}
function anotherProject() {
  const existing = h.store.projects.get(projectId);
  if (existing === undefined) throw new Error('Missing seeded project');
  const id = randomUUID();
  h.store.projects.set(id, { ...existing, id, name: 'Another project' });
  return id;
}

describe('Product ideas routes', () => {
  it('captures in a customer project, renames and moves with versions', async () => {
    const idea = await create('  Captured idea  ');
    const path = `/api/product/ideas/${idea.id}`;
    expect(
      (await request(h.app).get(path).set(person).query({ customerId })).body.data,
    ).toMatchObject({ title: 'Captured idea', projectId, productId });
    const renamed = await request(h.app)
      .patch(path)
      .set(person)
      .send({ ...op(), baseVersion: 1, title: 'Renamed idea' });
    expect(renamed.body.data).toMatchObject({ title: 'Renamed idea', version: 2 });
    const destination = anotherProject();
    const moved = await request(h.app)
      .patch(path)
      .set(person)
      .send({ ...op(), baseVersion: 2, projectId: destination });
    expect(moved.body.data).toMatchObject({ projectId: destination, productId, version: 3 });
    const list = await request(h.app)
      .get('/api/product/ideas')
      .set(person)
      .query({ customerId, projectId: destination });
    expect(list.body.data).toHaveLength(1);
  });
  it('rejects empty titles, missing projects, stale updates, and foreign customers', async () => {
    const invalid = await request(h.app)
      .post('/api/product/ideas')
      .set(person)
      .send({ ...op(), projectId, title: '' });
    expect(invalid.status).toBe(400);
    expect(
      (
        await request(h.app)
          .post('/api/product/ideas')
          .set(person)
          .send({ ...op(), projectId: randomUUID(), title: 'Missing' })
      ).status,
    ).toBe(404);
    const idea = await create();
    const path = `/api/product/ideas/${idea.id}`;
    const stale = await request(h.app)
      .patch(path)
      .set(person)
      .send({ ...op(), baseVersion: 0, title: 'Stale' });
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
          .send({ ...op(), customerId: other, baseVersion: 1, title: 'Wrong' })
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
    expect(
      (
        await request(h.app)
          .post(`${path}/convert`)
          .set(person)
          .send({ ...op(), customerId: other, baseVersion: 1 })
      ).status,
    ).toBe(404);
  });
  it('replays create, rename/move and delete before looking up a removed project or idea', async () => {
    const input = { ...op(), projectId, title: 'Captured once' };
    const first = await request(h.app).post('/api/product/ideas').set(person).send(input);
    const path = `/api/product/ideas/${String(first.body.data.id)}`;
    const edit = { ...op(), baseVersion: 1, title: 'Moved idea', projectId: anotherProject() };
    const moved = await request(h.app).patch(path).set(person).send(edit);
    expect(moved.status).toBe(200);
    h.store.projects.delete(edit.projectId);
    expect((await request(h.app).patch(path).set(person).send(edit)).body.data).toEqual(
      moved.body.data,
    );
    expect(
      (
        await request(h.app)
          .patch(path)
          .set(person)
          .send({ ...edit, title: 'Mismatch' })
      ).body.error.code,
    ).toBe('OP_MISMATCH');
    const remove = { ...op(), baseVersion: 2 };
    const removed = await request(h.app).delete(path).set(person).send(remove);
    expect(removed.status).toBe(200);
    expect((await request(h.app).delete(path).set(person).send(remove)).body.data).toEqual(
      removed.body.data,
    );
    h.store.projects.delete(projectId);
    expect(
      (await request(h.app).post('/api/product/ideas').set(person).send(input)).body.data,
    ).toEqual(first.body.data);
    expect(
      (
        await request(h.app)
          .post('/api/product/ideas')
          .set(person)
          .send({ ...input, title: 'Mismatch' })
      ).body.error.code,
    ).toBe('OP_MISMATCH');
  });
  it('converts atomically with description revisions, notes and a recoverable source-file owner', async () => {
    const idea = await create('A captured area');
    const subject = { kind: 'idea' as const, id: idea.id };
    const description = {
      ...op(),
      by: 'auth0|ada',
      subject,
      body: 'First description',
      baseRevision: 0,
      source: 'person' as const,
      sourceNoteIds: [],
    };
    await h.product.descriptions.write(description);
    await h.product.descriptions.write({
      ...description,
      opId: randomUUID(),
      body: 'Refined description',
      baseRevision: 1,
      source: 'ask',
      sourceNoteIds: [randomUUID()],
    });
    const note = await h.product.notes.add({
      ...op(),
      by: 'auth0|ada',
      subject,
      body: 'What we heard',
    });
    const parent = await h.product.areas.create({ ...op(), productId, title: 'Parent', by: 'ada' });
    const command = { ...op(), baseVersion: 1, parentId: parent.id };
    const converted = await request(h.app)
      .post(`/api/product/ideas/${idea.id}/convert`)
      .set(person)
      .send(command);
    expect(converted.status, JSON.stringify(converted.body)).toBe(201);
    const area = converted.body.data as Area;
    expect(area).toMatchObject({
      title: 'A captured area',
      projectId: null,
      productId,
      convertedFromIdeaId: idea.id,
      version: 1,
    });
    const destination = { kind: 'area' as const, id: area.id };
    expect((await h.product.descriptions.get(customerId, destination))?.body).toBe(
      'Refined description',
    );
    expect(await h.product.descriptions.revisions(customerId, destination)).toHaveLength(2);
    expect((await h.product.notes.list(customerId, destination))[0]).toMatchObject({
      id: note.id,
      body: note.body,
    });
    expect(await h.product.descriptions.get(customerId, subject)).toBeNull();
    expect(await h.product.notes.list(customerId, subject)).toEqual([]);
    expect((await h.product.ideas.get(customerId, idea.id))?.convertedToAreaId).toBe(area.id);
    expect(
      (await request(h.app).get('/api/product/ideas').set(person).query({ customerId })).body.data,
    ).toEqual([]);
    expect(
      (
        await request(h.app)
          .get('/api/product/ideas')
          .set(person)
          .query({ customerId, includeConverted: 'true' })
      ).body.data,
    ).toHaveLength(1);
    expect(convertedAttachmentSource(area)).toEqual(subject);
    expect(await h.product.ops.pending(100)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          op: 'relink',
          fromKind: 'idea',
          fromId: idea.id,
          toKind: 'area',
          toId: area.id,
          doneAt: null,
        }),
      ]),
    );
    const replay = await request(h.app)
      .post(`/api/product/ideas/${idea.id}/convert`)
      .set(person)
      .send(command);
    expect(replay.body.data).toEqual(area);
    const twice = await request(h.app)
      .post(`/api/product/ideas/${idea.id}/convert`)
      .set(person)
      .send({ ...op(), baseVersion: 2 });
    expect(twice.status).toBe(409);
    expect(twice.body.error.code).toBe('ALREADY_CONVERTED');
  });
  it('rolls conversion back on a failed transaction, then retries and creates only one area', async () => {
    const idea = await create();
    const path = `/api/product/ideas/${idea.id}/convert`;
    const parent = await h.product.areas.create({ ...op(), productId, title: 'Parent', by: 'ada' });
    const command = { ...op(), baseVersion: 1, parentId: parent.id };
    h.product.memory.beforeCommit = () => {
      throw new Error('Injected conversion failure');
    };
    const failed = await request(h.app).post(path).set(person).send(command);
    expect(failed.status).toBe(500);
    expect(await h.product.areas.ofProduct(customerId, productId)).toHaveLength(1);
    expect((await h.product.ideas.get(customerId, idea.id))?.convertedToAreaId).toBeNull();
    expect(await h.product.ops.pending(100)).toEqual([]);
    h.product.memory.beforeCommit = undefined;
    const results = await Promise.all([
      request(h.app).post(path).set(person).send(command),
      request(h.app).post(path).set(person).send(command),
    ]);
    expect(results.map((result) => result.status)).toEqual([201, 201]);
    expect(results[0].body.data).toEqual(results[1].body.data);
    expect(await h.product.areas.ofProduct(customerId, productId)).toHaveLength(2);
    expect(await h.product.features.list(customerId)).toEqual([]);
  });
  it('deletes an idea with its content and receipts the result after the subject is gone', async () => {
    const idea = await create();
    const subject = { kind: 'idea' as const, id: idea.id };
    await h.product.notes.add({ ...op(), by: 'auth0|ada', subject, body: 'An idea note' });
    const command = { ...op(), baseVersion: 1 };
    const path = `/api/product/ideas/${idea.id}`;
    const deleted = await request(h.app).delete(path).set(person).send(command);
    expect(deleted.status).toBe(200);
    expect((await request(h.app).delete(path).set(person).send(command)).body.data).toEqual(
      deleted.body.data,
    );
    expect(await h.product.notes.list(customerId, subject)).toEqual([]);
    expect((await request(h.app).get(path).set(person).query({ customerId })).status).toBe(404);
    expect((await h.product.ops.pending(100))[0]).toMatchObject({
      op: 'unlink',
      fromKind: 'idea',
      fromId: idea.id,
    });
  });
});
