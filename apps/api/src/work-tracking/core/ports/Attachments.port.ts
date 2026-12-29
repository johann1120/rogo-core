// Attachments (_plans/target-chat-and-attachments.md, phase 1): the published port for files a
// person pasted, dropped or picked where text is written. The attachments routes upload, read and
// remove through it; work items, change request intake and target chat link a file to what it
// belongs to and read it back. A file is referenced, not owned: `link` is idempotent, one file may
// belong to several owners, and a file nothing links to for a day is swept
// (`_rogo/architecture/attachments.md`).

import {
  type AttachmentOwnerKind,
  type AttachmentStoredContentType,
  attachmentRefsIn,
} from '@rogo/api-schemas';

import type { PersonActor } from '../../../shared/core/domain/actor.js';
import { DomainError } from '../../../shared/core/domain/errors.js';
import { nameBasedUuid } from '../../../shared/core/domain/name-based-uuid.js';

export interface AttachmentFile {
  id: string;
  customerId: string;
  // Metadata only: the bytes never live under it.
  filename: string;
  contentType: AttachmentStoredContentType;
  bytes: number;
  sha256: string;
  createdBy: string | null;
  createdAt: Date;
  unreferencedSince: Date | null;
}

export interface LinkedAttachmentFile extends AttachmentFile {
  linkedAt: Date;
}

export interface AttachmentOwner {
  kind: AttachmentOwnerKind;
  id: string;
}

export interface AttachmentUpload {
  customerId: string;
  filename: string;
  // As the browser declared it; checked against the allowlist and, for an image or a PDF, against
  // its magic bytes.
  contentType: string;
  content: Buffer;
}

export interface AttachmentSweepResult {
  // Files nothing linked to for the retention window.
  removed: number;
  // Bytes on disk with no row (an upload that died between its two writes).
  orphans: number;
}

export type AttachmentRefusal =
  | 'NOT_FOUND'
  | 'EMPTY'
  | 'TOO_LARGE'
  | 'UNSUPPORTED_TYPE'
  | 'CONTENT_MISMATCH'
  | 'UNSAFE_ARCHIVE'
  | 'LINKED'
  | 'TOO_MANY';

export class AttachmentRefusedError extends DomainError {
  constructor(
    public readonly refusal: AttachmentRefusal,
    message: string,
    // The ids a link named that are not files of its customer.
    public readonly ids: readonly string[] = [],
  ) {
    super(message);
    this.name = 'AttachmentRefusedError';
  }
}

export interface Attachments {
  // Stores a file under its customer, unreferenced until something links it.
  upload(by: PersonActor, upload: AttachmentUpload): Promise<AttachmentFile>;
  uploadGenerated(by: PersonActor, upload: AttachmentUpload): Promise<AttachmentFile>;
  get(id: string): Promise<AttachmentFile | null>;
  // The files of these ids that are there, in one read; an id with no file is left out.
  getMany(ids: readonly string[]): Promise<AttachmentFile[]>;
  // The file and its bytes; null when there is no such file.
  read(id: string): Promise<{ file: AttachmentFile; content: Buffer } | null>;
  // An owner's files, in the order they were linked.
  ofOwner(owner: AttachmentOwner): Promise<LinkedAttachmentFile[]>;
  // The current link owners, for customer consistency at an external read boundary.
  ownersOf(id: string): Promise<AttachmentOwner[]>;
  // Links these files to the owner, idempotently. Every id must be a file of `customerId`
  // (NOT_FOUND names those that are not, and nothing is linked); an owner holds at most
  // ATTACHMENT_MAX_PER_OWNER files (TOO_MANY).
  link(customerId: string, owner: AttachmentOwner, ids: readonly string[]): Promise<void>;
  // Removes the owner's links to these files, or all of its links; a file left with none is
  // unreferenced from now.
  unlink(owner: AttachmentOwner, ids?: readonly string[]): Promise<void>;
  // Removes a file nothing links to; a linked one is refused (LINKED).
  remove(id: string): Promise<void>;
  // One pass of the sweep; null when another process holds its lease.
  sweep(): Promise<AttachmentSweepResult | null>;
}

export function filesNamedBy(input: object): string[] {
  const sent = 'attachmentIds' in input ? (input.attachmentIds as string[] | undefined) : undefined;
  const named = Object.values(input).flatMap((value) =>
    typeof value === 'string' ? attachmentRefsIn(value) : [],
  );
  return [...new Set([...(sent ?? []), ...named])];
}

export function askConversationOwner(id: string): AttachmentOwner {
  return { kind: 'ask_conversation', id };
}

export const SITE_MESSAGE_OWNER = 'site_message';
export const SITE_AGENT_FILE_OWNER = 'site_agent_file';

export function messageFileOwner(conversationId: string, fileId: string): AttachmentOwner {
  return {
    kind: SITE_MESSAGE_OWNER,
    id: nameBasedUuid('rogo:site-message-file\u0000', `${conversationId}\u0000${fileId}`),
  };
}

export function agentFileOwner(conversationId: string, fileId: string): AttachmentOwner {
  return {
    kind: SITE_AGENT_FILE_OWNER,
    id: nameBasedUuid('rogo:site-agent-file\u0000', `${conversationId}\u0000${fileId}`),
  };
}

export function inConversation(
  owners: readonly AttachmentOwner[],
  conversationId: string,
  fileId: string,
): boolean {
  const wanted = [messageFileOwner(conversationId, fileId), agentFileOwner(conversationId, fileId)];
  return owners.some((owner) =>
    wanted.some((one) => one.kind === owner.kind && one.id === owner.id),
  );
}

export function inSomeConversation(owners: readonly AttachmentOwner[]): boolean {
  return owners.some(
    (owner) => owner.kind === SITE_MESSAGE_OWNER || owner.kind === SITE_AGENT_FILE_OWNER,
  );
}

let _impl: Attachments | undefined;

export function registerAttachments(impl: Attachments): void {
  _impl = impl;
}

export function getAttachments(): Attachments {
  if (!_impl) throw new Error('Attachments not wired. Call wireSharedPorts() first.');
  return _impl;
}

export function resetAttachments(): void {
  _impl = undefined;
}
