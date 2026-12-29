// The attachments routes through the api as it is built (_plans/target-chat-and-attachments.md,
// 1.4): a person uploads, reads back byte for byte, lists an owner's files and removes one nothing
// links to; the upload's raw body is read behind auth (401 with no token) and the default deny (a
// System is refused); over 10 MB answers 413, a type not allowed or an image that is not one 415;
// a read serves an image inline and anything else as a download, never sniffed.

import { randomUUID } from 'node:crypto';

import { ATTACHMENT_MAX_BYTES } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { authJwtMiddleware } from '../../src/platform/features/middleware/auth.js';
import { buildExpressApp } from '../../src/server.js';
import { getAttachments } from '../../src/work-tracking/core/ports/Attachments.port.js';
import { onLoopback } from '../_helpers/loopback.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  Buffer.alloc(4 * 1024 * 1024, 7),
]);

function codeOf(res: request.Response): string {
  return (res.body as { error: { code: string } }).error.code;
}

describe('/api/attachments', () => {
  let h: TestHarness;
  const customerId = TEST_IDS.customerId;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  const upload = (query: Record<string, string>, body: Buffer, headers = PERSON) =>
    request(h.app)
      .post('/api/attachments')
      .query(query)
      .set(headers)
      .set('content-type', 'application/octet-stream')
      .send(body);

  it('stores a 4 MB PNG and reads it back byte for byte, inline and never sniffed', async () => {
    const res = await upload({ customerId, filename: 'shot.png', contentType: 'image/png' }, PNG);
    expect(res.status).toBe(201);
    const data = (res.body as { data: { id: string } }).data;
    expect(data).toMatchObject({
      customerId,
      filename: 'shot.png',
      contentType: 'image/png',
      bytes: PNG.byteLength,
    });

    const read = await request(h.app)
      .get(`/api/attachments/${data.id}`)
      .query({ customerId: customerId })
      .set(PERSON)
      .buffer(true)
      .parse((r, done) => {
        const chunks: Buffer[] = [];
        r.on('data', (chunk: Buffer) => chunks.push(chunk));
        r.on('end', () => {
          done(null, Buffer.concat(chunks));
        });
      });
    expect(read.status).toBe(200);
    expect(Buffer.compare(read.body as Buffer, PNG)).toBe(0);
    expect(read.headers['content-type']).toBe('image/png');
    expect(read.headers['x-content-type-options']).toBe('nosniff');
    expect(read.headers['content-disposition']).toBe("inline; filename*=UTF-8''shot.png");
  });

  it('serves anything but an image as a download', async () => {
    const res = await upload(
      { customerId, filename: 'run log.txt', contentType: 'text/plain' },
      Buffer.from('a line\n'),
    );
    const { id } = (res.body as { data: { id: string } }).data;
    const read = await request(h.app)
      .get(`/api/attachments/${id}`)
      .query({ customerId: customerId })
      .set(PERSON);
    expect(read.headers['content-disposition']).toBe("attachment; filename*=UTF-8''run%20log.txt");
    expect(read.text).toBe('a line\n');
  });

  it('keeps a JSON file whole: the type travels in the query', async () => {
    const res = await upload(
      { customerId, filename: 'a.json', contentType: 'application/json' },
      Buffer.from('{"a":1}'),
    );
    expect(res.status).toBe(201);
    const { id } = (res.body as { data: { id: string } }).data;
    const read = await getAttachments().read(id);
    expect(read?.content.toString()).toBe('{"a":1}');
  });

  it('answers 413 over 10 MB', async () => {
    const big = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(ATTACHMENT_MAX_BYTES + 1)]);
    const res = await upload({ customerId, filename: 'big.png', contentType: 'image/png' }, big);
    expect(res.status).toBe(413);
    expect(codeOf(res)).toBe('TOO_LARGE');
  });

  it('answers 415 for a type not allowed and an image that is not one', async () => {
    const html = await upload(
      { customerId, filename: 'x.svg', contentType: 'image/svg+xml' },
      Buffer.from('<script>alert(1)</script>'),
    );
    expect(html.status).toBe(415);
    expect(codeOf(html)).toBe('UNSUPPORTED_TYPE');
    const fake = await upload(
      { customerId, filename: 'x.png', contentType: 'image/png' },
      Buffer.from('<html>not a png</html>'),
    );
    expect(fake.status).toBe(415);
    expect(codeOf(fake)).toBe('CONTENT_MISMATCH');
  });

  it('serves HTML as a sandboxed download and bounds uploads, including inferred HTML', async () => {
    const html = '<!doctype html><script>parent.alert(1)</script>';
    const res = await upload(
      { customerId, filename: 'screen.html', contentType: 'text/html' },
      Buffer.from(html),
    );
    expect(res.status).toBe(201);
    const read = await request(h.app)
      .get(`/api/attachments/${String(res.body.data.id)}`)
      .query({ customerId })
      .set(PERSON);
    expect(read.headers['content-disposition']).toBe("attachment; filename*=UTF-8''screen.html");
    expect(read.headers['content-security-policy']).toBe('sandbox');
    expect(read.headers['content-type']).toBe('text/html');
    expect(read.text).toBe(html);
    const full = await upload(
      { customerId, filename: 'page.html', contentType: 'text/html' },
      Buffer.alloc(ATTACHMENT_MAX_BYTES, 'a'),
    );
    expect(full.status).toBe(201);
    const large = await upload(
      { customerId, filename: 'screen.html', contentType: 'application/octet-stream' },
      Buffer.alloc(ATTACHMENT_MAX_BYTES + 1, 'a'),
    );
    expect(large.status).toBe(413);
    expect(codeOf(large)).toBe('TOO_LARGE');
    const binary = await upload(
      { customerId, filename: 'screen.html', contentType: 'text/html' },
      Buffer.from([255, 0]),
    );
    expect(binary.status).toBe(415);
    expect(codeOf(binary)).toBe('CONTENT_MISMATCH');
  });

  it('answers 400 for an empty file and for a query without a customer', async () => {
    const empty = await upload(
      { customerId, filename: 'x.txt', contentType: 'text/plain' },
      Buffer.alloc(0),
    );
    expect(empty.status).toBe(400);
    expect(codeOf(empty)).toBe('EMPTY');
    const noCustomer = await upload(
      { filename: 'x.txt', contentType: 'text/plain' },
      Buffer.from('hi'),
    );
    expect(noCustomer.status).toBe(400);
  });

  it('refuses a System on every route', async () => {
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops@example.com',
    });
    const system = { 'x-test-user': 'pm-client@clients' };
    const res = await upload(
      { customerId, filename: 'x.txt', contentType: 'text/plain' },
      Buffer.from('hi'),
      system,
    );
    expect(res.status).toBe(403);
    expect(codeOf(res)).toBe('SYSTEM_NOT_ALLOWED');
    const id = randomUUID();
    for (const call of [
      request(h.app).get(`/api/attachments/${id}`).query({ customerId: customerId }),
      request(h.app)
        .get('/api/attachments')
        .query({ customerId: customerId, ownerKind: 'work_item', ownerId: id }),
      request(h.app).delete(`/api/attachments/${id}`),
    ]) {
      const refused = await call.set(system);
      expect(refused.status).toBe(403);
    }
  });

  it('answers 401 with no token, before the body is read', async () => {
    const app = onLoopback(buildExpressApp({ authMiddleware: authJwtMiddleware }));
    const res = await request(app)
      .post('/api/attachments')
      .query({ customerId, filename: 'x.png', contentType: 'image/png' })
      .set('content-type', 'application/octet-stream')
      // Small: the refusal comes before the body is read, and a large one would still be writing.
      .send(PNG.subarray(0, 64));
    expect(res.status).toBe(401);
    expect(h.attachments.files.size).toBe(0);
  });

  it("lists an owner's files and removes one nothing links to; a linked one is 409", async () => {
    const add = async (filename: string) => {
      const res = await upload({ customerId, filename, contentType: 'image/png' }, PNG);
      return (res.body as { data: { id: string } }).data.id;
    };
    const a = await add('a.png');
    const b = await add('b.png');
    const created = await request(h.app)
      .post('/api/work-items')
      .set(PERSON)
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
    await getAttachments().link(customerId, owner, [a]);

    const list = await request(h.app)
      .get('/api/attachments')
      .query({ customerId: customerId, ownerKind: owner.kind, ownerId: owner.id })
      .set(PERSON);
    expect((list.body as { data: { id: string }[] }).data.map((f) => f.id)).toEqual([a]);

    const linked = await request(h.app).delete(`/api/attachments/${a}`).set(PERSON);
    expect(linked.status).toBe(409);
    expect(codeOf(linked)).toBe('LINKED');
    expect((await request(h.app).delete(`/api/attachments/${b}`).set(PERSON)).status).toBe(204);
    expect(
      (
        await request(h.app)
          .get(`/api/attachments/${b}`)
          .query({ customerId: customerId })
          .set(PERSON)
      ).status,
    ).toBe(404);
  });
});
