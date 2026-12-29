// Attachments (_plans/target-chat-and-attachments.md, phase 1): a file a person pastes, drops or
// picks where text is written — a screenshot in a work item's description, a log in a chat. A
// file is stored once, under its customer, and referenced by what it belongs to (`links`): one
// screenshot can belong to a conversation and to the work item drafted from it. A file nothing
// links to for a day is swept. In Markdown a file is `![name](attachment:<id>)`.

import { z } from 'zod';

// 10 MB a file.
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
// HTML screen mockups are deliberately smaller than general files.
export const ATTACHMENT_MOCKUP_MAX_BYTES = 300 * 1024;
export const ATTACHMENT_ARCHIVE_TYPE = 'application/zip';
export const ATTACHMENT_ARCHIVE_MAX_FILES = 500;
export const ATTACHMENT_ARCHIVE_MAX_BYTES = 50 * 1024 * 1024;
// At most this many files belong to one owner.
export const ATTACHMENT_MAX_PER_OWNER = 20;

// What may be uploaded. Images and PDFs are checked against their magic bytes; text is text.
export const ATTACHMENT_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
] as const;
export const ATTACHMENT_CONTENT_TYPES = [
  ...ATTACHMENT_IMAGE_TYPES,
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/html',
  'text/csv',
  'text/x-log',
  'application/json',
  'application/x-ndjson',
  ATTACHMENT_ARCHIVE_TYPE,
] as const;
export const attachmentContentTypeSchema = z.enum(ATTACHMENT_CONTENT_TYPES);
export type AttachmentContentType = z.infer<typeof attachmentContentTypeSchema>;
export const ATTACHMENT_GENERATED_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;
export const ATTACHMENT_GENERATED_MAX_BYTES = 5 * 1024 * 1024;
export const attachmentStoredContentTypeSchema = z.enum([
  ...ATTACHMENT_CONTENT_TYPES,
  ...ATTACHMENT_GENERATED_TYPES,
]);
export type AttachmentStoredContentType = z.infer<typeof attachmentStoredContentTypeSchema>;

const TYPE_BY_EXTENSION: ReadonlyMap<string, AttachmentContentType> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['pdf', 'application/pdf'],
  ['txt', 'text/plain'],
  ['md', 'text/markdown'],
  ['markdown', 'text/markdown'],
  ['csv', 'text/csv'],
  ['html', 'text/html'],
  ['log', 'text/x-log'],
  ['json', 'application/json'],
  ['ndjson', 'application/x-ndjson'],
  ['jsonl', 'application/x-ndjson'],
  ['zip', ATTACHMENT_ARCHIVE_TYPE],
]);

export function attachmentTypeOf(filename: string): AttachmentContentType | undefined {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? undefined : TYPE_BY_EXTENSION.get(filename.slice(dot + 1).toLowerCase());
}

export function isAttachmentImage(contentType: string): boolean {
  return (ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(contentType);
}

export function isAttachmentMockup(contentType: string): boolean {
  return contentType.split(';')[0]?.trim().toLowerCase() === 'text/html';
}

export function isAttachmentArchive(contentType: string): boolean {
  return contentType === ATTACHMENT_ARCHIVE_TYPE;
}

// What a file can belong to.
export const attachmentOwnerKindSchema = z.enum([
  'work_item',
  'target_chat',
  'ask_conversation',
  'product',
  'project',
  'feature',
  'area',
  'idea',
  'description_revision',
  'site_conversation',
  'site_message',
  'site_agent_file',
  'work_item_proposal',
  'plan_check',
  'change_request',
]);
export type AttachmentOwnerKind = z.infer<typeof attachmentOwnerKindSchema>;

export const attachmentFilenameSchema = z.string().trim().min(1).max(255);

// `POST /api/attachments?customerId&filename&contentType` — the body is the file's bytes, sent as
// `application/octet-stream`: the type travels in the query, so a JSON file is never read by the
// api's JSON parser.
export const attachmentUploadQuerySchema = z.object({
  customerId: z.uuid(),
  filename: attachmentFilenameSchema,
  contentType: z.string().trim().min(1).max(255),
});
export type AttachmentUploadQuery = z.infer<typeof attachmentUploadQuerySchema>;

// `GET /api/attachments?ownerKind&ownerId` — an owner's files.
export const attachmentReadQuerySchema = z.object({ customerId: z.uuid() });
export type AttachmentReadQuery = z.infer<typeof attachmentReadQuerySchema>;

export const attachmentListQuerySchema = z.object({
  customerId: z.uuid(),
  ownerKind: attachmentOwnerKindSchema,
  ownerId: z.uuid(),
});
export type AttachmentListQuery = z.infer<typeof attachmentListQuerySchema>;

export const attachmentWireSchema = z.object({
  id: z.uuid(),
  customerId: z.uuid(),
  filename: z.string(),
  contentType: attachmentStoredContentTypeSchema,
  bytes: z.number().int().nonnegative(),
  createdAt: z.string(),
  // Present on owner reads; upload time and owner link time answer different questions.
  linkedAt: z.string().optional(),
});
export type AttachmentWire = z.infer<typeof attachmentWireSchema>;

// The ids a work item's save links, beside the `attachment:` refs in its Markdown.
export const attachmentIdsSchema = z.array(z.uuid()).max(ATTACHMENT_MAX_PER_OWNER);

// `![name](attachment:<uuid>)` — the one way Markdown names a file. Bounded like `<Markdown>`'s
// link arm, so a long line that never closes cannot backtrack.
export const ATTACHMENT_REF =
  /!\[([^\]\n]{0,200})\]\(attachment:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)/gi;

// The attachment ids a Markdown text names, in order, each once.
export function attachmentRefsIn(text: string | null | undefined): string[] {
  if (!text) return [];
  const ids: string[] = [];
  for (const match of text.matchAll(ATTACHMENT_REF)) {
    const id = match[2]?.toLowerCase();
    if (id !== undefined && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

// A Markdown text with each `![name](attachment:<id>)` as `name (attached)`: what a prompt, a
// change request's `requirements.md` and everything derived from it carry, where the file is
// named, not shown (_plans/target-chat-and-attachments.md, 2.5). A text that names none is
// returned as it is.
export function plainAttachmentRefs(text: string): string {
  return text.replaceAll(
    ATTACHMENT_REF,
    (_whole, name: string) => `${name.trim() || 'a file'} (attached)`,
  );
}
