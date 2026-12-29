import type { TextPage } from '@rogo/api-schemas/primitives';

import type { AttachmentFile } from './Attachments.port.js';

export interface ReadAttachment {
  file: AttachmentFile;
  content: Buffer;
}

interface AboutContent {
  name: string;
  contentType: string;
  bytes: number;
}

export type AttachmentView =
  | (AboutContent & { kind: 'text'; page: TextPage })
  | (AboutContent & { kind: 'picture'; content: Buffer })
  | (AboutContent & { kind: 'archive'; files: { path: string; bytes: number }[] })
  | (AboutContent & { kind: 'download' });

export interface AttachmentContentReader {
  view(read: ReadAttachment, at?: { path?: string; offset?: number }): Promise<AttachmentView>;
}

let implementation: AttachmentContentReader | undefined;

export function registerAttachmentContent(reader: AttachmentContentReader): void {
  implementation = reader;
}

export function getAttachmentContent(): AttachmentContentReader {
  if (implementation === undefined) throw new Error('AttachmentContent not wired');
  return implementation;
}

export function resetAttachmentContent(): void {
  implementation = undefined;
}
