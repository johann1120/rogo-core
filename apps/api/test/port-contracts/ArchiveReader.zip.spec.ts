import { expect, it } from 'vitest';

import { ZipArchiveReader } from '../../src/work-tracking/infrastructure/data/archive/attachments/ZipArchiveReader.js';
import { rawZip, zipOf } from '../_helpers/zip.js';
import { describeArchiveReaderContract } from './ArchiveReader.contract.js';

const reader = new ZipArchiveReader();

describeArchiveReaderContract('ZipArchiveReader', {
  reader,
  zip: (entries) => Promise.resolve(rawZip(entries)),
});

it('reads a zip another tool wrote', async () => {
  const files = await reader.unpack(await zipOf({ 'app/a.js': 'let a;', 'b.txt': 'b' }));
  expect(files.map((file) => file.path)).toEqual(['app/a.js', 'b.txt']);
});

it('stops at a zip bomb, whatever size it declares', async () => {
  const bomb = Buffer.alloc(200 * 1024 * 1024);
  const honest = rawZip([{ path: 'bomb', content: bomb }]);
  expect(honest.byteLength).toBeLessThan(1024 * 1024);
  await expect(reader.unpack(honest)).rejects.toMatchObject({ refusal: 'UNSAFE_ARCHIVE' });
  const lying = rawZip([{ path: 'bomb', content: bomb, declaredBytes: 10 }]);
  await expect(reader.unpack(lying)).rejects.toMatchObject({ name: 'AttachmentRefusedError' });
});
