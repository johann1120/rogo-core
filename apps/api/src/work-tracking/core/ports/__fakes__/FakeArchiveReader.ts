import { ArchiveCheck, unreadableArchive } from '../../domain/archive-check.js';
import type { ArchiveFile, ArchiveReader } from '../ArchiveReader.port.js';

export interface FakeArchiveEntry {
  path: string;
  content?: Buffer | string;
  link?: boolean;
  encrypted?: boolean;
}

const HEAD = Buffer.from('504b0304', 'hex');

export function fakeArchive(entries: readonly FakeArchiveEntry[]): Buffer {
  const body = entries.map((entry) => ({
    ...entry,
    content: Buffer.from(entry.content ?? '').toString('base64'),
  }));
  return Buffer.concat([HEAD, Buffer.from(JSON.stringify(body))]);
}

function entriesOf(content: Buffer): (FakeArchiveEntry & { content: string })[] {
  try {
    return JSON.parse(content.subarray(HEAD.byteLength).toString()) as (FakeArchiveEntry & {
      content: string;
    })[];
  } catch (error) {
    throw unreadableArchive(error);
  }
}

export class FakeArchiveReader implements ArchiveReader {
  async unpack(content: Buffer): Promise<ArchiveFile[]> {
    const check = new ArchiveCheck();
    const files: ArchiveFile[] = [];
    for (const entry of await Promise.resolve(entriesOf(content))) {
      const is = { link: entry.link === true, encrypted: entry.encrypted === true };
      if (check.entry(entry.path, is) === 'folder') continue;
      const bytes = Buffer.from(entry.content, 'base64');
      check.took(bytes.byteLength);
      check.unpacked(entry.path, bytes);
      files.push({ path: entry.path, content: bytes });
    }
    return files;
  }
}
