import { TEXT_PAGE_CHARS } from '@rogo/api-schemas/primitives';
import { describe, expect, it } from 'vitest';

import { AttachmentContent } from '../../../src/work-tracking/core/attachments/attachment-content.js';
import {
  FakeArchiveReader,
  fakeArchive,
} from '../../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import type { ReadAttachment } from '../../../src/work-tracking/core/ports/AttachmentContent.port.js';
import type { AttachmentFile } from '../../../src/work-tracking/core/ports/Attachments.port.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d', 'hex');
const reader = new AttachmentContent(new FakeArchiveReader());

function read(
  filename: string,
  contentType: AttachmentFile['contentType'],
  content: Buffer,
): ReadAttachment {
  return {
    content,
    file: {
      id: 'f1',
      customerId: 'c1',
      filename,
      contentType,
      bytes: content.byteLength,
      sha256: 'a'.repeat(64),
      createdBy: null,
      createdAt: new Date(0),
      unreferencedSince: null,
    },
  };
}

describe('AttachmentContent', () => {
  it('gives a text in parts, a picture as its bytes and anything else by name', async () => {
    const long = read('run.log', 'text/x-log', Buffer.from('a'.repeat(TEXT_PAGE_CHARS + 5)));
    const first = await reader.view(long);
    expect(first).toMatchObject({ kind: 'text', page: { offset: 0, nextOffset: TEXT_PAGE_CHARS } });
    expect(await reader.view(long, { offset: TEXT_PAGE_CHARS })).toMatchObject({
      page: { text: 'aaaaa', nextOffset: null },
    });
    expect(await reader.view(read('shot.png', 'image/png', PNG))).toMatchObject({
      kind: 'picture',
      contentType: 'image/png',
      content: PNG,
    });
    const pdf = read('spec.pdf', 'application/pdf', Buffer.from([37, 80, 68, 70, 45, 0]));
    expect(await reader.view(pdf)).toMatchObject({ kind: 'download', name: 'spec.pdf' });
  });

  it('offers a picture too large for a model as a download', async () => {
    const huge = Buffer.concat([PNG, Buffer.alloc(3_750_000)]);
    expect(await reader.view(read('big.png', 'image/png', huge))).toMatchObject({
      kind: 'download',
    });
  });

  it('lists a zip, then reads one file in it by its path', async () => {
    const zip = fakeArchive([
      { path: 'app/index.html', content: '<h1>hi</h1>' },
      { path: 'app/site.css', content: 'h1{}' },
      { path: 'app/logo.png', content: PNG },
      { path: 'app/font.woff2', content: Buffer.from([0, 1]) },
    ]);
    const app = read('app.zip', 'application/zip', zip);
    expect(await reader.view(app)).toMatchObject({
      kind: 'archive',
      files: [
        { path: 'app/index.html', bytes: 11 },
        { path: 'app/site.css', bytes: 4 },
        { path: 'app/logo.png', bytes: PNG.byteLength },
        { path: 'app/font.woff2', bytes: 2 },
      ],
    });
    expect(await reader.view(app, { path: 'app/site.css' })).toMatchObject({
      kind: 'text',
      page: { text: 'h1{}' },
    });
    expect(await reader.view(app, { path: 'app/logo.png' })).toMatchObject({ kind: 'picture' });
    expect(await reader.view(app, { path: 'app/font.woff2' })).toMatchObject({ kind: 'download' });
    await expect(reader.view(app, { path: 'app' })).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
    const text = read('a.txt', 'text/plain', Buffer.from('a'));
    await expect(reader.view(text, { path: 'x' })).rejects.toMatchObject({ refusal: 'NOT_FOUND' });
  });
});
