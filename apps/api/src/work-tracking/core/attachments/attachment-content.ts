import { isAttachmentArchive, isAttachmentImage } from '@rogo/api-schemas';
import { pageText, type TextPage } from '@rogo/api-schemas/primitives';

import type { ArchiveReader } from '../ports/ArchiveReader.port.js';
import type {
  AttachmentContentReader,
  AttachmentView,
  ReadAttachment,
} from '../ports/AttachmentContent.port.js';
import { AttachmentRefusedError } from '../ports/Attachments.port.js';
import { contentTypeOf, isText, MAGIC } from './file-types.js';

const MAX_PICTURE_BYTES = 3_750_000;

function pictureTypeOf(contentType: string, content: Buffer): boolean {
  const magic = new Map(Object.entries(MAGIC)).get(contentType);
  return isAttachmentImage(contentType) && magic?.(content) === true;
}

function viewOf(
  name: string,
  contentType: string,
  content: Buffer,
  offset: number,
): AttachmentView {
  const about = { name, contentType, bytes: content.byteLength };
  if (pictureTypeOf(contentType, content))
    return content.byteLength > MAX_PICTURE_BYTES
      ? { kind: 'download', ...about }
      : { kind: 'picture', ...about, content };
  if (!isText(content)) return { kind: 'download', ...about };
  const page: TextPage = pageText(content.toString('utf8'), offset);
  return { kind: 'text', ...about, page };
}

export class AttachmentContent implements AttachmentContentReader {
  constructor(private readonly archives: ArchiveReader) {}

  async view({ file, content }: ReadAttachment, at: { path?: string; offset?: number } = {}) {
    const offset = at.offset ?? 0;
    if (!isAttachmentArchive(file.contentType)) {
      if (at.path !== undefined)
        throw new AttachmentRefusedError('NOT_FOUND', `${file.filename} is not a zip.`);
      return viewOf(file.filename, file.contentType, content, offset);
    }
    const files = await this.archives.unpack(content);
    if (at.path === undefined)
      return {
        kind: 'archive' as const,
        name: file.filename,
        contentType: file.contentType,
        bytes: file.bytes,
        files: files.map((one) => ({ path: one.path, bytes: one.content.byteLength })),
      };
    const inside = files.find((one) => one.path === at.path);
    if (inside === undefined)
      throw new AttachmentRefusedError('NOT_FOUND', `${file.filename} holds no ${at.path}.`);
    return viewOf(inside.path, contentTypeOf('', inside.path), inside.content, offset);
  }
}
