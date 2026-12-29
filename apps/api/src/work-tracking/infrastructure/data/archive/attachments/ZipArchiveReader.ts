import type { Readable } from 'node:stream';

import { type Entry, fromBuffer, getFileNameLowLevel, type ZipFile } from 'yauzl';

import { ArchiveCheck, unreadableArchive } from '../../../../core/domain/archive-check.js';
import type { ArchiveFile, ArchiveReader } from '../../../../core/ports/ArchiveReader.port.js';
import { AttachmentRefusedError } from '../../../../core/ports/Attachments.port.js';

const UNIX = 3;
const FILE_TYPE = 0o17_0000;
const LINK = 0o12_0000;

function open(content: Buffer): Promise<ZipFile> {
  return new Promise((resolve, reject) => {
    fromBuffer(content, { lazyEntries: true, decodeStrings: false }, (error, zip) => {
      if (error === null) resolve(zip);
      else reject(error);
    });
  });
}

function isLink(entry: Entry): boolean {
  const mode = entry.externalFileAttributes >>> 16;
  return entry.versionMadeBy >>> 8 === UNIX && (mode & FILE_TYPE) === LINK;
}

async function contentOf(zip: ZipFile, entry: Entry, check: ArchiveCheck): Promise<Buffer> {
  const stream: Readable = await zip.openReadStreamPromise(entry);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    const bytes = chunk as Buffer;
    check.took(bytes.byteLength);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

export class ZipArchiveReader implements ArchiveReader {
  async unpack(content: Buffer): Promise<ArchiveFile[]> {
    try {
      const zip = await open(content);
      const check = new ArchiveCheck();
      const files: ArchiveFile[] = [];
      for await (const entry of zip.eachEntry()) {
        const path = getFileNameLowLevel(
          entry.generalPurposeBitFlag,
          entry.fileNameRaw,
          entry.extraFields,
          true,
        );
        const kind = check.entry(path, { link: isLink(entry), encrypted: entry.isEncrypted() });
        if (kind === 'folder') continue;
        const bytes = await contentOf(zip, entry, check);
        check.unpacked(path, bytes);
        files.push({ path, content: bytes });
      }
      return files;
    } catch (error) {
      if (error instanceof AttachmentRefusedError) throw error;
      throw unreadableArchive(error);
    }
  }
}
