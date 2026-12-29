import { ATTACHMENT_ARCHIVE_MAX_BYTES, ATTACHMENT_ARCHIVE_MAX_FILES } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { FakeArchiveEntry } from '../../src/work-tracking/core/ports/__fakes__/FakeArchiveReader.js';
import type { ArchiveReader } from '../../src/work-tracking/core/ports/ArchiveReader.port.js';
import { AttachmentRefusedError } from '../../src/work-tracking/core/ports/Attachments.port.js';

export function describeArchiveReaderContract(
  name: string,
  harness: {
    reader: ArchiveReader;
    zip: (entries: readonly FakeArchiveEntry[]) => Promise<Buffer>;
  },
): void {
  const { reader, zip } = harness;
  const refusal = async (entries: readonly FakeArchiveEntry[]): Promise<string> => {
    const content = await zip(entries);
    return reader.unpack(content).then(
      () => 'accepted',
      (error: unknown) => {
        if (!(error instanceof AttachmentRefusedError)) throw error;
        return `${error.refusal}: ${error.message}`;
      },
    );
  };

  const both = (a: string, b: string) =>
    refusal([
      { path: a, content: '1' },
      { path: b, content: '2' },
    ]);

  describe(`ArchiveReader contract — ${name}`, () => {
    it('returns every file at its path with its bytes, and no folder', async () => {
      const files = await reader.unpack(
        await zip([
          { path: 'app/' },
          { path: 'app/index.html', content: '<h1>é</h1>' },
          { path: 'app/css/site.css', content: 'h1{}' },
          { path: 'Größe.txt', content: '' },
        ]),
      );
      expect(files.map((file) => [file.path, file.content.toString()])).toEqual([
        ['app/index.html', '<h1>é</h1>'],
        ['app/css/site.css', 'h1{}'],
        ['Größe.txt', ''],
      ]);
    });

    it.each([
      '../out.txt',
      'app/../../out.txt',
      '/etc/passwd',
      'C:/x.txt',
      String.raw`app\..\out.txt`,
      './x.txt',
      'app//x.txt',
      'a\nb.txt',
    ])('refuses the path %j', async (path) => {
      expect(await refusal([{ path, content: 'x' }])).toMatch(/^UNSAFE_ARCHIVE: .*plain path/);
    });

    it('refuses a link, an encrypted file, a .git folder and a zip inside', async () => {
      expect(await refusal([{ path: 'x', content: '/etc', link: true }])).toMatch(/a link/);
      expect(await refusal([{ path: 'x', content: 'x', encrypted: true }])).toMatch(/encrypted/);
      expect(await refusal([{ path: 'app/.git/config', content: 'x' }])).toMatch(/\.git folder/);
      const inner = await zip([{ path: 'x', content: 'x' }]);
      expect(await refusal([{ path: 'inner.bin', content: inner }])).toMatch(/another zip/);
      expect(await refusal([{ path: 'plan.xlsx', content: inner }])).toBe('accepted');
    });

    it('refuses two entries that land on one name', async () => {
      expect(await both('a.txt', 'a.txt')).toMatch(/two entries/);
      expect(await both('a.txt', 'A.txt')).toMatch(/two entries/);
      expect(await both('a/b.txt', 'a')).toMatch(/two entries/);
      expect(await both('a', 'a/b.txt')).toMatch(/under a file/);
    });

    it('takes as many files as the limit and refuses one more', async () => {
      const files = Array.from({ length: ATTACHMENT_ARCHIVE_MAX_FILES }, (_, n) => ({
        path: `f${String(n)}`,
        content: 'x',
      }));
      expect(await refusal(files)).toBe('accepted');
      expect(await refusal([...files, { path: 'more', content: 'x' }])).toMatch(/over 500 files/);
    });

    it('refuses what unpacks over the limit', async () => {
      const half = Buffer.alloc(ATTACHMENT_ARCHIVE_MAX_BYTES / 2);
      const two = [
        { path: 'a', content: half },
        { path: 'b', content: half },
      ];
      expect(await refusal(two)).toBe('accepted');
      expect(await refusal([...two, { path: 'c', content: 'x' }])).toMatch(/bytes unpacked/);
    });

    it('refuses bytes that are not a zip', async () => {
      const broken = Buffer.concat([Buffer.from('504b0304', 'hex'), Buffer.from('nothing more')]);
      await expect(reader.unpack(broken)).rejects.toMatchObject({ refusal: 'CONTENT_MISMATCH' });
    });
  });
}
