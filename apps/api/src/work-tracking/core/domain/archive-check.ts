import { ATTACHMENT_ARCHIVE_MAX_BYTES, ATTACHMENT_ARCHIVE_MAX_FILES } from '@rogo/api-schemas';

import { AttachmentRefusedError } from '../ports/Attachments.port.js';

const OFFICE = /\.(?:docx|xlsx|pptx)$/i;
const DRIVE = /^[a-z]:/i;

export const isZip = (content: Buffer) =>
  content.subarray(0, 4).equals(Buffer.from('504b0304', 'hex'));

const shown = (path: string) => JSON.stringify(path.slice(0, 200));

function refuse(message: string): never {
  throw new AttachmentRefusedError('UNSAFE_ARCHIVE', message);
}

function leavesRoot(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || DRIVE.test(path)) return true;
  return path.split('/').some((part) => part === '' || part === '.' || part === '..');
}

function hasControlCharacter(path: string): boolean {
  return Array.from(path, (char) => char.codePointAt(0) ?? 0).some(
    (code) => code < 32 || code === 127,
  );
}

export function unreadableArchive(cause: unknown): AttachmentRefusedError {
  const refusal = new AttachmentRefusedError('CONTENT_MISMATCH', 'The zip cannot be read.');
  refusal.cause = cause;
  return refusal;
}

export class ArchiveCheck {
  private readonly files = new Set<string>();
  private readonly folders = new Set<string>();
  private bytes = 0;

  entry(name: string, is: { link: boolean; encrypted: boolean }): 'file' | 'folder' {
    const folder = name.endsWith('/');
    const path = folder ? name.slice(0, -1) : name;
    if (leavesRoot(path) || hasControlCharacter(path))
      refuse(`The zip holds the path ${shown(name)}, which is not a plain path inside it.`);
    if (is.link) refuse(`The zip holds a link, ${shown(name)}.`);
    if (is.encrypted) refuse(`The zip holds an encrypted file, ${shown(name)}.`);
    const parts = path.normalize('NFC').toLowerCase().split('/');
    if (parts.includes('.git')) refuse('The zip holds a .git folder; leave it out.');
    const above = folder ? parts : parts.slice(0, -1);
    for (const [index] of above.entries()) {
      const parent = above.slice(0, index + 1).join('/');
      if (this.files.has(parent)) refuse(`The zip holds ${shown(name)} under a file.`);
      this.folders.add(parent);
    }
    if (folder) return 'folder';
    const key = parts.join('/');
    if (this.files.has(key) || this.folders.has(key))
      refuse(`The zip holds two entries named ${shown(name)}.`);
    this.files.add(key);
    if (this.files.size > ATTACHMENT_ARCHIVE_MAX_FILES)
      refuse(`The zip holds over ${String(ATTACHMENT_ARCHIVE_MAX_FILES)} files.`);
    return 'file';
  }

  took(bytes: number): void {
    this.bytes += bytes;
    if (this.bytes > ATTACHMENT_ARCHIVE_MAX_BYTES)
      refuse(`The zip is over ${String(ATTACHMENT_ARCHIVE_MAX_BYTES)} bytes unpacked.`);
  }

  unpacked(path: string, content: Buffer): void {
    if (isZip(content) && !OFFICE.test(path)) refuse(`The zip holds another zip, ${shown(path)}.`);
  }
}
