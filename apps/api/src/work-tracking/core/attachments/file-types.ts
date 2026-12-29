import {
  type AttachmentContentType,
  type AttachmentStoredContentType,
  attachmentTypeOf,
} from '@rogo/api-schemas';

import { isZip } from '../domain/archive-check.js';

export const MAGIC: Partial<Record<AttachmentStoredContentType, (head: Buffer) => boolean>> = {
  'application/zip': isZip,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': isZip,
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': isZip,
  'image/png': (b) => b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')),
  'image/jpeg': (b) => b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')),
  'image/gif': (b) => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')),
  'image/webp': (b) =>
    b.subarray(0, 4).toString('latin1') === 'RIFF' &&
    b.subarray(8, 12).toString('latin1') === 'WEBP',
  'application/pdf': (b) => b.subarray(0, 5).toString('latin1') === '%PDF-',
};

export const TEXT_TYPES: ReadonlySet<string> = new Set<AttachmentContentType>([
  'text/plain',
  'text/markdown',
  'text/html',
  'text/csv',
  'text/x-log',
  'application/json',
  'application/x-ndjson',
]);

// The type the upload is checked as: the declared one without its parameters, or the
// extension's when the browser could not name one.
export function contentTypeOf(declared: string, filename: string): string {
  const bare = (declared.split(';')[0] ?? '').trim().toLowerCase();
  if (bare !== '' && bare !== 'application/octet-stream') return bare;
  return attachmentTypeOf(filename) ?? bare;
}

export function isText(content: Buffer): boolean {
  if (content.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(content);
    return true;
  } catch {
    // silent-catch-ok: not UTF-8 is the answer, not a failure
    return false;
  }
}
