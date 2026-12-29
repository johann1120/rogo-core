// Where attachments are kept (_plans/target-chat-and-attachments.md, 1.1): a row per file and per
// link, and the file's bytes. The store keeps what it is given; the checks on a file's type, size
// and content are the service's (`attachments.ts`), before it calls here.

import type {
  AttachmentFile,
  AttachmentOwner,
  LinkedAttachmentFile,
} from '../../ports/Attachments.port.js';

export type NewAttachment = Omit<AttachmentFile, 'createdAt' | 'unreferencedSince'>;

export type LinkOutcome =
  | { ok: true }
  // Ids that are not files of the customer; nothing was linked.
  | { ok: false; missing: string[] }
  // The owner would hold more than the limit; nothing was linked.
  | { ok: false; tooMany: number };

export interface AttachmentStore {
  // Writes bytes first, then commits the row and its content reference, unreferenced from now.
  create(file: NewAttachment, content: Buffer): Promise<AttachmentFile>;
  get(id: string): Promise<AttachmentFile | null>;
  // The files of these ids that are there, in no particular order.
  getMany(ids: readonly string[]): Promise<AttachmentFile[]>;
  // The bytes; null when there are none.
  content(id: string): Promise<Buffer | null>;
  // The owner's files, in link order.
  ofOwner(owner: AttachmentOwner): Promise<LinkedAttachmentFile[]>;
  ownersOf(id: string): Promise<AttachmentOwner[]>;
  // In one transaction: every id a file of `customerId`, the owner at most `max` files after,
  // then the links (an existing one kept as it is) and each file referenced.
  link(
    customerId: string,
    owner: AttachmentOwner,
    ids: readonly string[],
    max: number,
  ): Promise<LinkOutcome>;
  // Removes the owner's links to these files (all of them when `ids` is absent); a file left with
  // no link is unreferenced from `now`.
  unlink(owner: AttachmentOwner, ids: readonly string[] | undefined, now: Date): Promise<void>;
  unlinkHeldBefore(ownerKind: string, before: Date, now: Date): Promise<void>;
  // Deletes the row, then its content reference and unreferenced bytes, of a file with no link.
  remove(id: string): Promise<'removed' | 'linked' | 'missing'>;
  // Files unreferenced since before `before`, oldest first, at most `limit`.
  unreferencedBefore(before: Date, limit: number): Promise<string[]>;
  // Idempotently retains legacy disk bytes before removing their disk copy. Called under lease.
  migrateLegacyContent(limit: number): Promise<number>;
  // Deletes old unreferenced mutable blobs after the upload grace. Called under lease.
  collectOrphanBlobs(before: Date): Promise<number>;
  // IDs with no owner row: dangling content refs, or disk bytes written before `before`
  // (a legacy upload in flight is newer).
  orphanContent(before: Date): Promise<string[]>;
  removeContent(id: string): Promise<void>;
  // One sweep at a time across processes; a process that died frees it by expiry.
  takeLease(holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
}
