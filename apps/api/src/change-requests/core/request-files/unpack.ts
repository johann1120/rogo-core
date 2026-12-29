import type { CrViewFile } from '@rogo/api-schemas';
import { isAttachmentArchive } from '@rogo/api-schemas';
import { getLogger } from '../../../logger.js';
import {
  type ArchiveFile,
  getArchiveReader,
} from '../../../work-tracking/core/ports/ArchiveReader.port.js';
import { getAttachments } from '../../../work-tracking/core/ports/Attachments.port.js';

const AGENT_FILE = /^(?:(?:claude(?:\.local)?|agents(?:\.override)?|gemini)\.md|\.mcp\.json)$/i;
const AGENT_FOLDER = /^\.(?:claude|codex|agents|cursor|gemini)$/i;

export interface UnpackedFile {
  readonly file: CrViewFile;
  readonly name: string;
  readonly content: Buffer | readonly ArchiveFile[];
}

function safeName(filename: string): string {
  const safe = filename
    .replaceAll(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^[.-]+/, '')
    .slice(0, 120);
  return safe === '' ? 'file' : safe;
}

const inert = (segment: string): string =>
  AGENT_FILE.test(segment) || AGENT_FOLDER.test(segment) ? `${segment}.sample` : segment;

const inertPath = (path: string): string =>
  path
    .split('/')
    .map((segment) => inert(segment))
    .join('/');

export function nameOnDisk(file: Pick<CrViewFile, 'id' | 'filename' | 'contentType'>): string {
  const filename = isAttachmentArchive(file.contentType)
    ? file.filename.replace(/\.zip$/i, '')
    : file.filename;
  return `${file.id.slice(0, 8)}-${safeName(filename)}`;
}

export async function unpacked(files: readonly CrViewFile[]): Promise<UnpackedFile[]> {
  const out: UnpackedFile[] = [];
  for (const file of files) {
    const read = await getAttachments().read(file.id);
    if (read === null) {
      getLogger().warn({ fileId: file.id }, 'request_files.bytes_missing');
      continue;
    }
    const name = nameOnDisk(file);
    if (!isAttachmentArchive(file.contentType)) {
      out.push({ file, name, content: read.content });
      continue;
    }
    const entries = await getArchiveReader().unpack(read.content);
    out.push({
      file,
      name,
      content: entries.map((entry) => ({ path: inertPath(entry.path), content: entry.content })),
    });
  }
  return out;
}

export function flattened(files: readonly UnpackedFile[]): ArchiveFile[] {
  return files.flatMap(({ name, content }) =>
    Buffer.isBuffer(content)
      ? [{ path: name, content }]
      : content.map((entry) => ({ path: `${name}/${entry.path}`, content: entry.content })),
  );
}
