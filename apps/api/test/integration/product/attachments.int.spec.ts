import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AttachmentOwnerRegistry,
  registerAttachmentOwners,
} from '../../../src/work-tracking/core/ports/AttachmentOwners.port.js';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from '../_setup.js';

const person = { 'x-test-user': 'auth0|ada' };
const { customerId, productId } = TEST_IDS;
let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
const write = () => ({ customerId, opId: randomUUID() });
async function area(title = 'Area') {
  return h.product.areas.create({ ...write(), productId, title, by: 'ada' });
}
async function file(customer: string = customerId) {
  const response = await request(h.app)
    .post('/api/attachments')
    .set(person)
    .query({ customerId: customer, filename: 'proof.txt', contentType: 'text/plain' })
    .set('content-type', 'application/octet-stream')
    .send(Buffer.from('Proof'));
  expect(response.status).toBe(201);
  return response.body.data.id as string;
}
function add(id: string, fileId: string, body = write()) {
  return request(h.app)
    .post(`/api/product/subjects/area/${id}/attachments`)
    .set(person)
    .send({ ...body, fileId });
}
function list(id: string, customer: string = customerId) {
  return request(h.app)
    .get('/api/attachments')
    .set(person)
    .query({ customerId: customer, ownerKind: 'area', ownerId: id });
}

describe('subject attachments and read consistency', () => {
  it('keeps unlinked previews readable only under the file customer and requires customer on external reads', async () => {
    const id = await file();
    expect(
      (await request(h.app).get(`/api/attachments/${id}`).set(person).query({ customerId })).text,
    ).toBe('Proof');
    expect(
      (
        await request(h.app)
          .get(`/api/attachments/${id}`)
          .set(person)
          .query({ customerId: randomUUID() })
      ).status,
    ).toBe(404);
    expect((await request(h.app).get(`/api/attachments/${id}`).set(person)).status).toBe(400);
    expect(
      (
        await request(h.app)
          .get('/api/attachments')
          .set(person)
          .query({ ownerKind: 'area', ownerId: randomUUID() })
      ).status,
    ).toBe(400);
  });
  it('adds once on retry and publishes owner link time separately from upload time', async () => {
    const f = await area(),
      id = await file(),
      body = write();
    const first = await add(f.id, id, body),
      replay = await add(f.id, id, body);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    expect(replay.body).toEqual(first.body);
    const read = await list(f.id);
    expect(read.status).toBe(200);
    expect(read.body.data).toEqual([
      expect.objectContaining({ id, linkedAt: expect.any(String), createdAt: expect.any(String) }),
    ]);
    expect(h.product.memory.state.attachmentOps.size).toBe(1);
    const other = await file();
    expect((await add(f.id, other, body)).body.error.code).toBe('OP_MISMATCH');
    expect((await list(f.id, randomUUID())).status).toBe(404);
    expect(
      (await request(h.app).get(`/api/attachments/${id}`).set(person).query({ customerId })).status,
    ).toBe(200);
  });
  it('compares the requested customer with every linked owner, including a stale foreign owner', async () => {
    const f = await area(),
      id = await file();
    await add(f.id, id);
    await getAttachments().link(customerId, { kind: 'work_item', id: randomUUID() }, [id]);
    expect(
      (await request(h.app).get(`/api/attachments/${id}`).set(person).query({ customerId })).status,
    ).toBe(404);
    registerAttachmentOwners(
      new AttachmentOwnerRegistry()
        .register('area', () => Promise.resolve(customerId))
        .register('work_item', () => Promise.resolve(randomUUID())),
    );
    expect(
      (await request(h.app).get(`/api/attachments/${id}`).set(person).query({ customerId })).status,
    ).toBe(404);
  });
  it('moves link-before-unlink, replays after the source is deleted and removes by receipt', async () => {
    const a = await area('Source'),
      b = await area('Destination'),
      id = await file();
    await add(a.id, id);
    const moved = { ...write(), toKind: 'area', toId: b.id };
    const first = await request(h.app)
      .post(`/api/product/subjects/area/${a.id}/attachments/${id}/move`)
      .set(person)
      .send(moved);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect((await list(a.id)).body.data).toEqual([]);
    expect((await list(b.id)).body.data).toHaveLength(1);
    expect(
      (
        await request(h.app)
          .delete(`/api/product/areas/${a.id}`)
          .set(person)
          .send({ ...write(), baseVersion: 1 })
      ).status,
    ).toBe(200);
    expect(
      (
        await request(h.app)
          .post(`/api/product/subjects/area/${a.id}/attachments/${id}/move`)
          .set(person)
          .send(moved)
      ).body,
    ).toEqual(first.body);
    const removed = write();
    expect(
      (
        await request(h.app)
          .delete(`/api/product/subjects/area/${b.id}/attachments/${id}`)
          .set(person)
          .send(removed)
      ).status,
    ).toBe(200);
    expect(
      (
        await request(h.app)
          .delete(`/api/product/subjects/area/${b.id}/attachments/${id}`)
          .set(person)
          .send(removed)
      ).status,
    ).toBe(200);
    expect((await list(b.id)).body.data).toEqual([]);
  });
  it('refuses too many at the destination before unlinking anything, and permits an already-held file', async () => {
    const a = await area('Source'),
      b = await area('Full destination');
    const ids = await Promise.all(Array.from({ length: 20 }, () => file()));
    await getAttachments().link(customerId, { kind: 'area', id: b.id }, ids);
    const id = await file();
    await add(a.id, id);
    const result = await request(h.app)
      .post(`/api/product/subjects/area/${a.id}/attachments/${id}/move`)
      .set(person)
      .send({ ...write(), toKind: 'area', toId: b.id });
    expect(result.status).toBe(422);
    expect(result.body.error.code).toBe('TOO_MANY');
    expect((await list(a.id)).body.data).toHaveLength(1);
    expect((await list(b.id)).body.data).toHaveLength(20);
    const heldFile = ids[0];
    if (heldFile === undefined) throw new Error('Missing destination file');
    expect((await add(b.id, heldFile)).status).toBe(201);
  });
  it('resumes the same queued move after a lost dependency and never unlinks before a successful link', async () => {
    const a = await area('Source'),
      b = await area('Destination'),
      id = await file();
    await add(a.id, id);
    const link = vi
      .spyOn(getAttachments(), 'link')
      .mockRejectedValueOnce(new Error('temporary attachment failure'));
    const body = { ...write(), toKind: 'area', toId: b.id };
    const first = await request(h.app)
      .post(`/api/product/subjects/area/${a.id}/attachments/${id}/move`)
      .set(person)
      .send(body);
    expect(first.status).toBe(500);
    expect((await list(a.id)).body.data).toHaveLength(1);
    const retry = await request(h.app)
      .post(`/api/product/subjects/area/${a.id}/attachments/${id}/move`)
      .set(person)
      .send(body);
    expect(retry.status, JSON.stringify(retry.body)).toBe(200);
    expect(link).toHaveBeenCalledTimes(2);
    expect((await list(a.id)).body.data).toEqual([]);
    expect((await list(b.id)).body.data).toHaveLength(1);
  });
  it('refuses foreign files, nonexistent subjects and a file absent from the source', async () => {
    const f = await area(),
      id = await file(),
      foreign = await file(randomUUID());
    expect((await add(f.id, foreign)).status).toBe(404);
    expect((await add(randomUUID(), id)).status).toBe(404);
    expect(
      (
        await request(h.app)
          .delete(`/api/product/subjects/area/${f.id}/attachments/${id}`)
          .set(person)
          .send(write())
      ).status,
    ).toBe(404);
    expect(
      (
        await request(h.app)
          .post(`/api/product/subjects/unknown/${f.id}/attachments`)
          .set(person)
          .send({ ...write(), fileId: id })
      ).status,
    ).toBe(404);
  });
});
