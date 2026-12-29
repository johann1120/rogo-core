// Attachments over the fake store (_plans/target-chat-and-attachments.md, 1.4): what an upload is
// refused for (empty, too large, a type not allowed, an image or a PDF that is not one, text that
// is not text), the type read from the filename when the browser could not name it, the filename
// kept as metadata, the link's refusals, and the sweep — a file unreferenced for the window goes,
// one linked or relinked stays, and bytes with no row go.

import {
  ATTACHMENT_GENERATED_MAX_BYTES,
  ATTACHMENT_GENERATED_TYPES,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MOCKUP_MAX_BYTES,
  attachmentRefsIn,
} from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import { person } from '../../../src/shared/core/domain/actor.js';
import {
  AttachmentsService,
  safeFilename,
} from '../../../src/work-tracking/core/attachments/attachments.js';
import { contentTypeOf } from '../../../src/work-tracking/core/attachments/file-types.js';
import { FakeAttachmentStore } from '../../../src/work-tracking/core/attachments/ports/__fakes__/FakeAttachmentStore.js';
import {
  FakeArchiveReader,
  fakeArchive,
} from '../../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import { AttachmentRefusedError } from '../../../src/work-tracking/core/ports/Attachments.port.js';

const CUSTOMER = '11111111-1111-4111-8111-111111111111';
const ADA = person('ada@example.com');
const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
const JPEG = Buffer.from('ffd8ffe00010', 'hex');
const GIF = Buffer.from('GIF89a\u0001\u0000', 'latin1');
const WEBP = Buffer.concat([
  Buffer.from('RIFF'),
  Buffer.from('00000000', 'hex'),
  Buffer.from('WEBPVP8 '),
]);
const PDF = Buffer.from('%PDF-1.7\n');

function service(now = () => new Date()) {
  const store = new FakeAttachmentStore();
  return {
    store,
    attachments: new AttachmentsService({
      store,
      archives: new FakeArchiveReader(),
      retentionHours: 24,
      now,
    }),
  };
}

async function refusal(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    if (error instanceof AttachmentRefusedError) return error.refusal;
    throw error;
  }
  return 'accepted';
}

describe('upload', () => {
  it.each([
    ['image/png', PNG],
    ['image/jpeg', JPEG],
    ['image/gif', GIF],
    ['image/webp', WEBP],
    ['application/pdf', PDF],
    ['text/plain', Buffer.from('a line\n')],
    ['text/html', Buffer.from('<!doctype html><p>hi</p>')],
    ['application/json', Buffer.from('{"a":1}')],
  ])('keeps a %s', async (contentType, content) => {
    const { attachments, store } = service();
    const file = await attachments.upload(ADA, {
      customerId: CUSTOMER,
      filename: 'f',
      contentType,
      content,
    });
    expect(file).toMatchObject({
      customerId: CUSTOMER,
      contentType,
      bytes: content.byteLength,
      createdBy: 'ada@example.com',
    });
    expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(store.contents.get(file.id)?.content).toEqual(content);
  });

  it('refuses an empty file, one over the limit, and a type not allowed', async () => {
    const { attachments } = service();
    const up = (contentType: string, content: Buffer) => () =>
      attachments.upload(ADA, { customerId: CUSTOMER, filename: 'f', contentType, content });
    expect(await refusal(up('text/plain', Buffer.alloc(0)))).toBe('EMPTY');
    expect(await refusal(up('text/plain', Buffer.alloc(ATTACHMENT_MAX_BYTES + 1, 'a')))).toBe(
      'TOO_LARGE',
    );
    expect(await refusal(up('image/svg+xml', Buffer.from('<svg/>')))).toBe('UNSUPPORTED_TYPE');
  });

  it('refuses an image or a PDF that is not one, and text that is not text', async () => {
    const { attachments } = service();
    const up = (contentType: string, content: Buffer) => () =>
      attachments.upload(ADA, { customerId: CUSTOMER, filename: 'f', contentType, content });
    expect(await refusal(up('image/png', JPEG))).toBe('CONTENT_MISMATCH');
    expect(await refusal(up('image/png', Buffer.from('<html>')))).toBe('CONTENT_MISMATCH');
    expect(await refusal(up('application/pdf', PNG))).toBe('CONTENT_MISMATCH');
    expect(await refusal(up('text/plain', PNG))).toBe('CONTENT_MISMATCH');
  });

  it('bounds every HTML upload by bytes, including an inferred type, and rejects binary HTML', async () => {
    const { attachments } = service();
    for (const declared of ['text/html', 'application/octet-stream']) {
      const up = (content: Buffer) =>
        attachments.upload(ADA, {
          customerId: CUSTOMER,
          filename: 'screen.html',
          contentType: declared,
          content,
        });
      expect((await up(Buffer.alloc(ATTACHMENT_MAX_BYTES, 'a'))).contentType).toBe('text/html');
      expect(await refusal(() => up(Buffer.alloc(ATTACHMENT_MAX_BYTES + 1, 'a')))).toBe(
        'TOO_LARGE',
      );
      expect(await refusal(() => up(Buffer.from([0])))).toBe('CONTENT_MISMATCH');
      expect(await refusal(() => up(Buffer.from([255])))).toBe('CONTENT_MISMATCH');
      expect(await refusal(() => up(Buffer.from('é'.repeat(ATTACHMENT_MAX_BYTES))))).toBe(
        'TOO_LARGE',
      );
    }
  });

  it('takes rendered Office documents only on the generated path, its HTML under its own limit', async () => {
    const { attachments } = service();
    const ZIP = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('rest')]);
    const html = Buffer.alloc(ATTACHMENT_MOCKUP_MAX_BYTES + 1, 'a');
    const file = (contentType: string, content: Buffer) => ({
      customerId: CUSTOMER,
      filename: 'plan',
      contentType,
      content,
    });
    for (const type of ATTACHMENT_GENERATED_TYPES) {
      expect(await refusal(() => attachments.upload(ADA, file(type, ZIP)))).toBe(
        'UNSUPPORTED_TYPE',
      );
      expect((await attachments.uploadGenerated(ADA, file(type, ZIP))).contentType).toBe(type);
      expect(
        await refusal(() => attachments.uploadGenerated(ADA, file(type, Buffer.from('text')))),
      ).toBe('CONTENT_MISMATCH');
    }
    expect((await attachments.uploadGenerated(ADA, file('text/html', html))).bytes).toBe(
      html.byteLength,
    );
    expect(
      await refusal(() =>
        attachments.uploadGenerated(
          ADA,
          file('text/html', Buffer.alloc(ATTACHMENT_GENERATED_MAX_BYTES + 1, 'a')),
        ),
      ),
    ).toBe('TOO_LARGE');
    expect(
      await refusal(() => attachments.uploadGenerated(ADA, file('application/zip', ZIP))),
    ).toBe('UNSUPPORTED_TYPE');
  });

  it('opens a zip before it keeps it, named or not', async () => {
    const { attachments, store } = service();
    const up = (contentType: string, content: Buffer) => () =>
      attachments.upload(ADA, { customerId: CUSTOMER, filename: 'app.zip', contentType, content });
    const app = fakeArchive([{ path: 'index.html', content: '<h1>hi</h1>' }]);
    for (const declared of ['application/zip', 'application/octet-stream'])
      expect((await up(declared, app)()).contentType).toBe('application/zip');
    const kept = store.files.size;
    const escaping = fakeArchive([{ path: '../x', content: 'x' }]);
    expect(await refusal(up('application/zip', escaping))).toBe('UNSAFE_ARCHIVE');
    expect(await refusal(up('application/zip', PNG))).toBe('CONTENT_MISMATCH');
    expect(store.files.size).toBe(kept);
  });

  it('reads the type from the extension when the browser named none', async () => {
    expect(contentTypeOf('application/octet-stream', 'run.log')).toBe('text/x-log');
    expect(contentTypeOf('', 'NOTES.MD')).toBe('text/markdown');
    expect(contentTypeOf('image/png; charset=binary', 'x')).toBe('image/png');
    expect(contentTypeOf('application/octet-stream', 'a.exe')).toBe('application/octet-stream');
    const { attachments } = service();
    const file = await attachments.upload(ADA, {
      customerId: CUSTOMER,
      filename: 'events.ndjson',
      contentType: 'application/octet-stream',
      content: Buffer.from('{}\n{}\n'),
    });
    expect(file.contentType).toBe('application/x-ndjson');
  });

  it('keeps the filename as metadata: the last segment, no control characters', () => {
    expect(safeFilename('../../etc/passwd')).toBe('passwd');
    expect(safeFilename(String.raw`C:\Users\ada\shot.png`)).toBe('shot.png');
    expect(safeFilename('a\u0000b\nc.png')).toBe('abc.png');
    expect(safeFilename('..')).toBe('attachment');
    expect(safeFilename('x'.repeat(300))).toHaveLength(255);
  });
});

describe('link', () => {
  it("refuses another customer's file, naming it", async () => {
    const { attachments } = service();
    const theirs = await attachments.upload(ADA, {
      customerId: '22222222-2222-4222-8222-222222222222',
      filename: 'f.png',
      contentType: 'image/png',
      content: PNG,
    });
    const error = await attachments
      .link(CUSTOMER, { kind: 'work_item', id: CUSTOMER }, [theirs.id])
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AttachmentRefusedError);
    expect((error as AttachmentRefusedError).ids).toEqual([theirs.id]);
  });

  it('refuses a 21st file for one owner', async () => {
    const { attachments } = service();
    const owner = { kind: 'work_item', id: CUSTOMER } as const;
    const ids: string[] = [];
    for (let n = 0; n < 21; n += 1) {
      const file = await attachments.upload(ADA, {
        customerId: CUSTOMER,
        filename: `${String(n)}.png`,
        contentType: 'image/png',
        content: PNG,
      });
      ids.push(file.id);
    }
    await attachments.link(CUSTOMER, owner, ids.slice(0, 20));
    expect(await refusal(() => attachments.link(CUSTOMER, owner, ids.slice(20)))).toBe('TOO_MANY');
  });

  it('refuses removing a linked file', async () => {
    const { attachments } = service();
    const file = await attachments.upload(ADA, {
      customerId: CUSTOMER,
      filename: 'f.png',
      contentType: 'image/png',
      content: PNG,
    });
    await attachments.link(CUSTOMER, { kind: 'work_item', id: CUSTOMER }, [file.id]);
    expect(await refusal(() => attachments.remove(file.id))).toBe('LINKED');
    await attachments.unlink({ kind: 'work_item', id: CUSTOMER });
    await attachments.remove(file.id);
    expect(await attachments.get(file.id)).toBeNull();
  });
});

describe('sweep', () => {
  it('holds its lease during content migration and releases it after a migration failure', async () => {
    const { attachments, store } = service();
    vi.spyOn(store, 'migrateLegacyContent').mockImplementation(async () => {
      expect(await store.takeLease('contender', 60_000)).toBe(false);
      throw new Error('migration interrupted');
    });
    await expect(attachments.sweep()).rejects.toThrow('migration interrupted');
    expect(await store.takeLease('contender', 60_000)).toBe(true);
  });

  it('removes a file unreferenced for the window, keeps one linked or relinked', async () => {
    let clock = new Date('2026-10-07T00:00:00Z');
    const { attachments, store } = service(() => clock);
    const upload = (filename: string) =>
      attachments.upload(ADA, {
        customerId: CUSTOMER,
        filename,
        contentType: 'image/png',
        content: PNG,
      });
    const loose = await upload('loose.png');
    const linked = await upload('linked.png');
    const relinked = await upload('relinked.png');
    const owner = { kind: 'work_item', id: CUSTOMER } as const;
    await attachments.link(CUSTOMER, owner, [linked.id, relinked.id]);
    // Uploaded "now" by the fake; the sweep's clock is a day and an hour later.
    for (const file of [loose, linked, relinked]) {
      const row = store.files.get(file.id);
      if (row?.unreferencedSince) row.unreferencedSince = new Date('2026-10-07T00:00:00Z');
    }
    await attachments.unlink(owner, [relinked.id]);
    await attachments.link(CUSTOMER, owner, [relinked.id]);
    clock = new Date('2026-10-08T01:00:00Z');
    expect(await attachments.sweep()).toEqual({ removed: 1, orphans: 0 });
    expect(await attachments.get(loose.id)).toBeNull();
    expect(store.contents.has(loose.id)).toBe(false);
    expect(await attachments.get(linked.id)).not.toBeNull();
    expect(await attachments.get(relinked.id)).not.toBeNull();
  });

  it('keeps a file unreferenced for less than the window', async () => {
    const { attachments } = service(() => new Date(Date.now() + 23 * 60 * 60_000));
    const file = await attachments.upload(ADA, {
      customerId: CUSTOMER,
      filename: 'f.png',
      contentType: 'image/png',
      content: PNG,
    });
    expect(await attachments.sweep()).toEqual({ removed: 0, orphans: 0 });
    expect(await attachments.get(file.id)).not.toBeNull();
  });

  it('removes bytes with no row, past the grace an upload in flight has', async () => {
    const { attachments, store } = service();
    store.contents.set('33333333-3333-4333-8333-333333333333', {
      content: Buffer.from('lost'),
      writtenAt: new Date(Date.now() - 2 * 60 * 60_000),
    });
    store.contents.set('44444444-4444-4444-8444-444444444444', {
      content: Buffer.from('in flight'),
      writtenAt: new Date(),
    });
    expect(await attachments.sweep()).toEqual({ removed: 0, orphans: 1 });
    expect([...store.contents.keys()]).toEqual(['44444444-4444-4444-8444-444444444444']);
  });

  it('answers null while another process holds the lease', async () => {
    const { attachments, store } = service();
    await store.takeLease('other', 60_000);
    expect(await attachments.sweep()).toBeNull();
  });
});

describe('attachmentRefsIn', () => {
  it('reads each attachment: image ref once, in order', () => {
    const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const text = `![one](attachment:${a}) and ![two](attachment:${b}) and ![again](attachment:${a}) [no](attachment:${b}) ![x](https://e.com/x.png)`;
    expect(attachmentRefsIn(text)).toEqual([a, b]);
    expect(attachmentRefsIn(null)).toEqual([]);
  });
});
