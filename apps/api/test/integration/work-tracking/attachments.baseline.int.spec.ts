// Phase 0: previews are readable before a form saves; links protect their bytes.
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { getAttachments } from '../../../src/work-tracking/core/ports/Attachments.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from '../_setup.js';

const person = { 'x-test-user': 'auth0|ada' };
afterEach(resetAllPorts);

describe('attachments baseline', () => {
  it('reads previews by id, lists by owner, refuses deletion while linked, then releases', async () => {
    const h = buildTestApp();
    const upload = await request(h.app)
      .post('/api/attachments')
      .set(person)
      .query({ customerId: TEST_IDS.customerId, filename: 'notes.txt', contentType: 'text/plain' })
      .set('content-type', 'application/octet-stream')
      .send(Buffer.from('Captured notes'));
    expect(upload.status).toBe(201);
    const id = upload.body.data.id as string;
    const preview = await request(h.app)
      .get(`/api/attachments/${id}`)
      .query({ customerId: TEST_IDS.customerId })
      .set(person);
    expect(preview.status).toBe(200);
    expect(preview.text).toBe('Captured notes');
    const created = await request(h.app)
      .post('/api/work-items')
      .set(person)
      .send({
        kind: 'request',
        clientId: TEST_IDS.clientId,
        customerId: TEST_IDS.customerId,
        projectIds: [TEST_IDS.projectId],
        title: 'Attachment owner',
        description: 'Keeps its files.',
      });
    expect(created.status).toBe(201);
    const owner = { kind: 'work_item' as const, id: created.body.data.id as string };
    await getAttachments().link(TEST_IDS.customerId, owner, [id]);
    const list = await request(h.app)
      .get('/api/attachments')
      .set(person)
      .query({ customerId: TEST_IDS.customerId, ownerKind: owner.kind, ownerId: owner.id });
    expect(list.status).toBe(200);
    expect(list.body.data).toEqual([expect.objectContaining({ id, filename: 'notes.txt' })]);
    const refused = await request(h.app).delete(`/api/attachments/${id}`).set(person);
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('LINKED');
    expect(
      (
        await request(h.app)
          .get(`/api/attachments/${id}`)
          .query({ customerId: TEST_IDS.customerId })
          .set(person)
      ).text,
    ).toBe('Captured notes');
    await getAttachments().unlink(owner);
    expect((await request(h.app).delete(`/api/attachments/${id}`).set(person)).status).toBe(204);
    expect(
      (
        await request(h.app)
          .get(`/api/attachments/${id}`)
          .query({ customerId: TEST_IDS.customerId })
          .set(person)
      ).status,
    ).toBe(404);
  });
  it('serves an uploaded image preview before any owner links it', async () => {
    const h = buildTestApp();
    const png = Buffer.from('89504e470d0a1a0a010203', 'hex');
    const uploaded = await request(h.app)
      .post('/api/attachments')
      .set(person)
      .query({ customerId: TEST_IDS.customerId, filename: 'preview.png', contentType: 'image/png' })
      .set('content-type', 'application/octet-stream')
      .send(png);
    const id = uploaded.body.data.id as string;
    expect(await getAttachments().ownersOf(id)).toEqual([]);
    const preview = await request(h.app)
      .get(`/api/attachments/${id}`)
      .query({ customerId: TEST_IDS.customerId })
      .set(person);
    expect(preview.status).toBe(200);
    expect(preview.headers['content-disposition']).toContain('inline');
    expect(preview.headers['content-type']).toBe('image/png');
  });
});
