import { randomUUID } from 'node:crypto';
import { SUBJECT_KINDS } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getAreaStore } from '../../../src/product/core/ports/AreaStore.port.js';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { EVERYONE } from '../../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const { customerId, productId, projectId } = TEST_IDS;
const person = { 'x-test-user': 'auth0|ada' };
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(resetAllPorts);
const op = () => ({ customerId, opId: randomUUID() });
const path = (kind: string, id: string) => `/api/product/subjects/${kind}/${id}`;

describe('Product subjects', () => {
  it('registers each subject kind, resolves each in its customer, and hides unknown kinds', async () => {
    expect(new Set(Object.keys(h.product.subjects.kinds))).toEqual(new Set(SUBJECT_KINDS));
    const write = { ...op(), by: 'auth0|ada', productId, projectId, title: 'Intake' };
    const feature = await h.product.features.create(write);
    const idea = await h.product.ideas.create({ ...write, opId: randomUUID() });
    const area = await getAreaStore().create({ ...op(), productId, title: 'Payments', by: 'ada' });
    for (const [kind, id] of [
      ['product', productId],
      ['project', projectId],
      ['area', area.id],
      ['idea', idea.id],
    ] as const) {
      expect((await h.product.subjects.resolve(customerId, kind, id, EVERYONE)).kind).toBe(kind);
      await expect(
        h.product.subjects.resolve(randomUUID(), kind, id, EVERYONE),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    }
    await expect(
      h.product.subjects.resolve(customerId, 'feature', feature.id, EVERYONE),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const missing = await request(h.app)
      .get(`${path('unknown', productId)}/notes`)
      .set(person)
      .query({ customerId });
    expect(missing.status).toBe(404);
  });
  it('stores area content and authorizes area attachment ownership through the shared registry', async () => {
    const area = await getAreaStore().create({ ...op(), productId, title: 'Payments', by: 'ada' });
    const url = path('area', area.id);
    const uploaded = await getAttachments().upload(
      { kind: 'person', sub: 'auth0|ada' },
      {
        customerId,
        filename: 'context.txt',
        contentType: 'text/plain',
        content: Buffer.from('Area context'),
      },
    );
    const edit = await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({
        ...op(),
        body: `Area purpose ![context](attachment:${uploaded.id})`,
        baseRevision: 0,
      });
    expect(edit.status, JSON.stringify(edit.body)).toBe(200);
    const note = await request(h.app)
      .post(`${url}/notes`)
      .set(person)
      .send({ ...op(), body: 'An area note' });
    expect(note.status).toBe(201);
    const page = await request(h.app).get(url).set(person).query({ customerId });
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect(page.body.data).toMatchObject({
      subject: { kind: 'area', id: area.id, productId },
      description: { revision: 1 },
      notes: [{ body: 'An area note' }],
      attachments: [{ id: uploaded.id }],
    });
    const foreign = await request(h.app).get(url).set(person).query({ customerId: randomUUID() });
    expect(foreign.status).toBe(404);
  });
  it('keeps revisions, records source notes, and restores through a new revision', async () => {
    const url = path('product', productId);
    const input = { ...op(), body: 'First description', baseRevision: 0 };
    const first = await request(h.app).put(`${url}/description`).set(person).send(input);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.data.revision).toBe(1);
    const noteId = randomUUID();
    const second = await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({ ...op(), body: 'Second description', baseRevision: 1, sourceNoteIds: [noteId] });
    expect(second.body.data.revision).toBe(2);
    const replay = await request(h.app).put(`${url}/description`).set(person).send(input);
    expect(replay.body.data).toEqual(first.body.data);
    const mismatch = await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({ ...input, body: 'Wrong' });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('OP_MISMATCH');
    const stale = await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({ ...op(), body: 'New edit', baseRevision: 0 });
    expect(stale.body.error.code).toBe('STALE');
    const restore = await request(h.app)
      .post(`${url}/description/restore`)
      .set(person)
      .send({ ...op(), revision: 1, baseRevision: 2 });
    expect(restore.body.data).toMatchObject({ body: input.body, revision: 3 });
    const history = await request(h.app)
      .get(`${url}/description/revisions`)
      .set(person)
      .query({ customerId });
    expect(history.body.data.map((r: { revision: number }) => r.revision)).toEqual([1, 2, 3]);
    expect(history.body.data[1].sourceNoteIds).toEqual([noteId]);
  });
  it('refuses missing attachment references before saving a document revision', async () => {
    const url = path('product', productId);
    const reply = await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({ ...op(), body: `![Context](attachment:${randomUUID()})`, baseRevision: 0 });
    expect(reply.status).toBe(404);
    expect(
      await h.product.descriptions.get(customerId, { kind: 'product', id: productId }),
    ).toBeNull();
  });
  it('supports versioned notes and replay after deletion, with customer and subject scope', async () => {
    const url = path('project', projectId);
    const add = { ...op(), body: 'A note' };
    const created = await request(h.app).post(`${url}/notes`).set(person).send(add);
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    const edit = await request(h.app)
      .patch(`${url}/notes/${id}`)
      .set(person)
      .send({ ...op(), body: 'Edited', baseVersion: 1 });
    expect(edit.body.data).toMatchObject({ body: 'Edited', version: 2 });
    const wrong = await request(h.app)
      .patch(`${path('product', productId)}/notes/${id}`)
      .set(person)
      .send({ ...op(), body: 'Wrong subject', baseVersion: 2 });
    expect(wrong.status).toBe(404);
    const remove = { ...op(), baseVersion: 2 };
    const deleted = await request(h.app).delete(`${url}/notes/${id}`).set(person).send(remove);
    expect(deleted.status).toBe(200);
    expect(
      (await request(h.app).delete(`${url}/notes/${id}`).set(person).send(remove)).body.data,
    ).toEqual(deleted.body.data);
    expect(
      (await request(h.app).get(`${url}/notes`).set(person).query({ customerId })).body.data,
    ).toEqual([]);
    const other = await request(h.app)
      .post(`${url}/notes`)
      .set(person)
      .send({ ...op(), customerId: randomUUID(), body: 'Foreign' });
    expect(other.status).toBe(404);
  });
  it('retains files referenced by any revision across removal, sweep, and restore', async () => {
    const files = getAttachments();
    const uploaded = await files.upload(
      { kind: 'person', sub: 'auth0|ada' },
      {
        customerId,
        filename: 'context.txt',
        contentType: 'text/plain',
        content: Buffer.from('Context'),
      },
    );
    const url = path('product', productId);
    const first = await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({ ...op(), baseRevision: 0, body: `![Context](attachment:${uploaded.id})` });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    await request(h.app)
      .put(`${url}/description`)
      .set(person)
      .send({ ...op(), baseRevision: 1, body: 'No current file' });
    await files.unlink({ kind: 'product', id: productId }, [uploaded.id]);
    await files.sweep();
    expect(await files.read(uploaded.id)).not.toBeNull();
    const restored = await request(h.app)
      .post(`${url}/description/restore`)
      .set(person)
      .send({ ...op(), baseRevision: 2, revision: 1 });
    expect(restored.status).toBe(200);
    expect((await files.ofOwner({ kind: 'product', id: productId })).map((f) => f.id)).toContain(
      uploaded.id,
    );
  });
});
