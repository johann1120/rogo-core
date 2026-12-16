// The attachments api, from the browser (_plans/target-chat-and-attachments.md, 2.1): upload a
// file, read an owner's list, read a file's bytes, remove one nothing links to. Linking is not
// here: an owner links its files in its own save.

import {
  type AttachmentOwnerKind,
  type AttachmentWire,
  attachmentWireSchema,
} from '@rogo/api-schemas';
import { truncate } from '@rogo/api-schemas/primitives';

import {
  type BrowserApi,
  browserFetch,
  browserFetchBlob,
  browserUpload,
} from '@/shared/lib/browserApi';

// The browser leaves `File.type` empty for a type it does not know; the api then reads the type
// from the filename's extension.
export function declaredTypeOf(file: File): string {
  return file.type === '' ? 'application/octet-stream' : file.type;
}

export async function uploadAttachment(
  api: BrowserApi,
  customerId: string,
  file: File,
  signal?: AbortSignal,
): Promise<AttachmentWire> {
  const query = new URLSearchParams({
    customerId,
    filename: file.name === '' ? 'pasted' : file.name,
    contentType: declaredTypeOf(file),
  });
  const envelope = await browserUpload<{ data: unknown }>(
    api,
    `/api/attachments?${query.toString()}`,
    file,
    signal === undefined ? {} : { signal },
  );
  return attachmentWireSchema.parse(envelope.data);
}

export async function fetchAttachments(
  api: BrowserApi,
  customerId: string,
  owner: { kind: AttachmentOwnerKind; id: string },
  signal?: AbortSignal,
): Promise<AttachmentWire[]> {
  const query = new URLSearchParams({ customerId, ownerKind: owner.kind, ownerId: owner.id });
  const envelope = await browserFetch<{ data: unknown[] }>(
    api,
    `/api/attachments?${query.toString()}`,
    signal === undefined ? {} : { signal },
  );
  return envelope.data.map((row) => attachmentWireSchema.parse(row));
}

export function fetchAttachmentBlob(
  api: BrowserApi,
  customerId: string,
  id: string,
  signal?: AbortSignal,
): Promise<Blob> {
  return browserFetchBlob(
    api,
    `/api/attachments/${encodeURIComponent(id)}?${new URLSearchParams({ customerId }).toString()}`,
    signal === undefined ? {} : { signal },
  );
}

// Markdown's one way to name a file, as `<Markdown>` renders it.
export function attachmentMarkdown(file: Pick<AttachmentWire, 'id' | 'filename'>): string {
  const alt = truncate(file.filename.replaceAll(/[[\]\r\n]/g, ' '), 200);
  return `![${alt}](attachment:${file.id})`;
}
