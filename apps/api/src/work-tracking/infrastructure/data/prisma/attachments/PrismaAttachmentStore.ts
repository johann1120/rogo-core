// Attachment metadata and links stay in work_tracking; mutable content belongs to the shared
// blob store. Legacy disk content is read until the leased sweep migrates it. References commit
// with the file row; deletion is row, reference, then bytes, with crash leftovers swept later.

import { readdir, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import type { AttachmentFile as AttachmentRow, Prisma, PrismaClient } from '@prisma/client';
import { type AttachmentStoredContentType, attachmentOwnerKindSchema } from '@rogo/api-schemas';
import type { Logger } from 'pino';
import { isAbsence } from '../../../../../shared/core/domain/absent-on.js';
import { canonicalJson, sha256 } from '../../../../../shared/core/domain/content-digest.js';
import type { IBlobStore } from '../../../../../shared/core/ports/BlobStore.port.js';
import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';

import type {
  AttachmentStore,
  LinkOutcome,
  NewAttachment,
} from '../../../../core/attachments/ports/AttachmentStore.port.js';
import type {
  AttachmentFile,
  AttachmentOwner,
  LinkedAttachmentFile,
} from '../../../../core/ports/Attachments.port.js';

const LEASE_KEY = 'sweep_lease';
const SCOPE = 'work-tracking';
const BLOB_KIND = 'attachment';
const CONTENT_ROLE = 'content';
const ownerOf = (id: string) => ({ kind: 'attachment', id });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type Tx = Prisma.TransactionClient;

function fileOf(row: AttachmentRow): AttachmentFile {
  return {
    id: row.id,
    customerId: row.customerId,
    filename: row.filename,
    contentType: row.contentType as AttachmentStoredContentType,
    bytes: row.bytes,
    sha256: row.sha256,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    unreferencedSince: row.unreferencedSince,
  };
}

export class PrismaAttachmentStore implements AttachmentStore {
  private readonly leaseKey: string;
  private readonly logger: Pick<Logger, 'warn'> | undefined;

  // `leaseKey` lets a contract suite take its own lease beside the running api's.
  constructor(
    private readonly prisma: PrismaClient,
    private readonly root: string,
    private readonly blobs: IBlobStore<Tx>,
    private readonly leases: ISweepLeases,
    // `logger`: a file the sweep could not stat for another reason than it being gone. Work
    // tracking may not import the api's logger (depcruise); the composition root passes it.
    options: { leaseKey?: string; logger?: Pick<Logger, 'warn'> } = {},
  ) {
    this.leaseKey = options.leaseKey ?? LEASE_KEY;
    this.logger = options.logger;
  }

  // Only a server-minted uuid ever reaches the filesystem.
  private pathOf(id: string): string {
    if (!UUID.test(id)) throw new Error(`not an attachment id: ${id}`);
    return path.join(this.root, id);
  }

  async create(file: NewAttachment, content: Buffer): Promise<AttachmentFile> {
    this.pathOf(file.id);
    await this.blobs.put(SCOPE, file.sha256, content, BLOB_KIND);
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.attachmentFile.create({
        data: {
          id: file.id,
          customerId: file.customerId,
          filename: file.filename,
          contentType: file.contentType,
          bytes: file.bytes,
          sha256: file.sha256,
          createdBy: file.createdBy,
          unreferencedSince: new Date(),
        },
      });
      await this.blobs.refIn(tx, SCOPE, ownerOf(file.id), CONTENT_ROLE, file.sha256);
      return created;
    });
    return fileOf(row);
  }

  async get(id: string): Promise<AttachmentFile | null> {
    if (!UUID.test(id)) return null;
    const row = await this.prisma.attachmentFile.findUnique({ where: { id } });
    return row === null ? null : fileOf(row);
  }

  async getMany(ids: readonly string[]): Promise<AttachmentFile[]> {
    const wanted = [...new Set(ids)].filter((id) => UUID.test(id));
    if (wanted.length === 0) return [];
    const rows = await this.prisma.attachmentFile.findMany({ where: { id: { in: wanted } } });
    return rows.map((row) => fileOf(row));
  }

  async content(id: string): Promise<Buffer | null> {
    if (!UUID.test(id)) return null;
    const file = await this.prisma.attachmentFile.findUnique({ where: { id } });
    if (file === null) return null;
    const blob = await this.blobs.get(SCOPE, file.sha256);
    if (blob !== null) {
      const content =
        blob.value instanceof Uint8Array
          ? Buffer.from(blob.value)
          : Buffer.from(canonicalJson(blob.value), 'utf8');
      if (sha256(content) !== file.sha256) throw new Error('Attachment blob digest does not match');
      return content;
    }
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a validated uuid under the root
      return await readFile(this.pathOf(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async ownersOf(id: string): Promise<AttachmentOwner[]> {
    const links = await this.prisma.attachmentLink.findMany({
      where: { attachmentId: id },
      select: { ownerKind: true, ownerId: true },
    });
    return links.map((link) => ({
      kind: attachmentOwnerKindSchema.parse(link.ownerKind),
      id: link.ownerId,
    }));
  }

  async ofOwner(owner: AttachmentOwner): Promise<LinkedAttachmentFile[]> {
    const links = await this.prisma.attachmentLink.findMany({
      where: { ownerKind: owner.kind, ownerId: owner.id },
      include: { file: true },
      orderBy: [{ linkedAt: 'asc' }, { attachmentId: 'asc' }],
    });
    return links.map((link) => ({ ...fileOf(link.file), linkedAt: link.linkedAt }));
  }

  link(
    customerId: string,
    owner: AttachmentOwner,
    ids: readonly string[],
    max: number,
  ): Promise<LinkOutcome> {
    return this.prisma.$transaction((tx) => this.linkIn(tx, customerId, owner, ids, max));
  }

  // The link inside a caller's transaction: a work item's save links its files in its own
  // (_plans/target-chat-and-attachments.md, 2.4). The files' rows are locked first, so a sweep
  // cannot delete one between the check and the link.
  async linkIn(
    tx: Tx,
    customerId: string,
    owner: AttachmentOwner,
    ids: readonly string[],
    max: number,
  ): Promise<LinkOutcome> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) return { ok: true };
    const valid = wanted.filter((id) => UUID.test(id));
    const found =
      valid.length === 0
        ? []
        : await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text FROM work_tracking.files
            WHERE id = ANY(${valid}::uuid[]) AND customer_id = ${customerId}::uuid
            FOR UPDATE`;
    const have = new Set(found.map((row) => row.id));
    const missing = wanted.filter((id) => !have.has(id));
    if (missing.length > 0) return { ok: false, missing };
    const held = await tx.attachmentLink.findMany({
      where: { ownerKind: owner.kind, ownerId: owner.id },
      select: { attachmentId: true },
    });
    const after = new Set([...held.map((row) => row.attachmentId), ...wanted]).size;
    if (after > max) return { ok: false, tooMany: after };
    await tx.attachmentLink.createMany({
      data: wanted.map((attachmentId) => ({
        attachmentId,
        ownerKind: owner.kind,
        ownerId: owner.id,
      })),
      skipDuplicates: true,
    });
    await tx.attachmentFile.updateMany({
      where: { id: { in: wanted } },
      data: { unreferencedSince: null },
    });
    return { ok: true };
  }

  // An owner's files become `ids` (with `replace`, every other is unlinked first), inside a
  // caller's transaction: a work item's save. A refusal leaves the caller to roll back.
  async setLinksIn(
    tx: Tx,
    customerId: string,
    owner: AttachmentOwner,
    ids: readonly string[],
    replace: boolean,
    max: number,
    now: Date,
  ): Promise<LinkOutcome> {
    if (replace) {
      const held = await tx.attachmentLink.findMany({
        where: { ownerKind: owner.kind, ownerId: owner.id },
        select: { attachmentId: true },
      });
      const kept = new Set(ids);
      const dropped = held.map((row) => row.attachmentId).filter((id) => !kept.has(id));
      if (dropped.length > 0) await this.unlinkIn(tx, owner, dropped, now);
    }
    return this.linkIn(tx, customerId, owner, ids, max);
  }

  // An owner kind's links as its own store writes them, in its transaction: a work item's save
  // (_plans/target-chat-and-attachments.md, 2.4). A refusal is answered, never thrown, for the
  // caller to roll back with its own error.
  ownerLinks(
    kind: AttachmentOwner['kind'],
    max: number,
  ): {
    write(
      tx: Tx,
      customerId: string,
      ownerId: string,
      plan: { ids: readonly string[]; replace: boolean },
    ): Promise<{ missing: string[] } | { tooMany: number } | null>;
    removeAll(tx: Tx, ownerId: string): Promise<void>;
  } {
    return {
      write: async (tx, customerId, ownerId, plan) => {
        const outcome = await this.setLinksIn(
          tx,
          customerId,
          { kind, id: ownerId },
          plan.ids,
          plan.replace,
          max,
          new Date(),
        );
        return outcome.ok ? null : outcome;
      },
      removeAll: (tx, ownerId) => this.unlinkIn(tx, { kind, id: ownerId }, undefined, new Date()),
    };
  }

  unlink(owner: AttachmentOwner, ids: readonly string[] | undefined, now: Date): Promise<void> {
    return this.prisma.$transaction((tx) => this.unlinkIn(tx, owner, ids, now));
  }

  // The unlink inside a caller's transaction (a work item's save or delete).
  async unlinkIn(
    tx: Tx,
    owner: AttachmentOwner,
    ids: readonly string[] | undefined,
    now: Date,
  ): Promise<void> {
    const removed = await tx.attachmentLink.findMany({
      where: {
        ownerKind: owner.kind,
        ownerId: owner.id,
        ...(ids !== undefined && { attachmentId: { in: [...ids] } }),
      },
      select: { attachmentId: true },
    });
    if (removed.length === 0) return;
    const touched = removed.map((row) => row.attachmentId);
    await tx.attachmentLink.deleteMany({
      where: { ownerKind: owner.kind, ownerId: owner.id, attachmentId: { in: touched } },
    });
    await tx.attachmentFile.updateMany({
      where: { id: { in: touched }, links: { none: {} } },
      data: { unreferencedSince: now },
    });
  }

  async unlinkHeldBefore(ownerKind: string, before: Date, now: Date): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const where = { ownerKind, linkedAt: { lt: before } };
      const old = await tx.attachmentLink.findMany({ where, select: { attachmentId: true } });
      if (old.length === 0) return;
      await tx.attachmentLink.deleteMany({ where });
      await tx.attachmentFile.updateMany({
        where: { id: { in: old.map((row) => row.attachmentId) }, links: { none: {} } },
        data: { unreferencedSince: now },
      });
    });
  }

  async remove(id: string): Promise<'removed' | 'linked' | 'missing'> {
    if (!UUID.test(id)) return 'missing';
    const outcome = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text FROM work_tracking.files WHERE id = ${id}::uuid FOR UPDATE`;
      if (rows.length === 0) return 'missing' as const;
      if ((await tx.attachmentLink.count({ where: { attachmentId: id } })) > 0) {
        return 'linked' as const;
      }
      await tx.attachmentFile.delete({ where: { id } });
      return 'removed' as const;
    });
    if (outcome === 'removed') await this.removeContent(id);
    return outcome;
  }

  async unreferencedBefore(before: Date, limit: number): Promise<string[]> {
    const rows = await this.prisma.attachmentFile.findMany({
      where: { unreferencedSince: { lt: before } },
      orderBy: { unreferencedSince: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  // Called only while the attachment sweep holds its lease. Put first, then lock and validate
  // the still-present owner before adding its ref. A delete racing the disk read cannot leave
  // a new ref behind. Disk is removed only after that transaction commits.
  async migrateLegacyContent(limit: number): Promise<number> {
    let names: string[];
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- legacy root from DATA_DIR
      names = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let migrated = 0;
    for (const id of names.filter((name) => UUID.test(name))) {
      if (migrated >= limit) break;
      const row = await this.prisma.attachmentFile.findUnique({ where: { id } });
      if (row === null) continue;
      let content: Buffer;
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- validated attachment uuid
        content = await readFile(this.pathOf(id));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      await this.blobs.put(SCOPE, row.sha256, content, BLOB_KIND);
      const retained = await this.prisma.$transaction(async (tx) => {
        const present = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text FROM work_tracking.files WHERE id = ${id}::uuid FOR UPDATE`;
        if (present.length === 0) return false;
        await this.blobs.refIn(tx, SCOPE, ownerOf(id), CONTENT_ROLE, row.sha256);
        return true;
      });
      if (retained) {
        await this.removeLegacyContent(id);
        migrated += 1;
      }
    }
    return migrated;
  }

  // Failed uploads can leave a put with no ref. The caller supplies the existing one-hour
  // orphan grace, keeping recent puts safe while their row/ref transaction is still in flight.
  async collectOrphanBlobs(before: Date): Promise<number> {
    const candidates = await this.prisma.blob.findMany({
      where: { scope: SCOPE, kind: BLOB_KIND, createdAt: { lt: before }, refs: { none: {} } },
      select: { digest: true },
      take: 200,
    });
    let removed = 0;
    for (const { digest } of candidates) {
      if (await this.blobs.delete(SCOPE, digest)) removed += 1;
    }
    return removed;
  }

  // A listed file's mtime; null when it is gone since the listing — or could not be read, which is
  // skipped as before and logged.
  private async modifiedAt(id: string, name: string): Promise<Date | null> {
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- a validated uuid under the root
      const info = await stat(path.join(this.root, name));
      return info.mtime;
    } catch (error) {
      if (!isAbsence(error, ['ENOENT'])) {
        this.logger?.warn({ attachmentId: id, err: error }, 'attachments.sweep.stat_failed');
      }
      return null;
    }
  }

  async orphanContent(before: Date): Promise<string[]> {
    const refs = await this.prisma.blobRef.findMany({
      where: { scope: SCOPE, ownerKind: 'attachment', role: CONTENT_ROLE },
      select: { ownerId: true },
    });
    let names: string[];
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- the root, from DATA_DIR
      names = await readdir(this.root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      names = [];
    }
    const old: string[] = refs.map((ref) => ref.ownerId).filter((id) => UUID.test(id));
    for (const name of names) {
      const id = name.endsWith('.partial') ? name.slice(0, -'.partial'.length) : name;
      if (!UUID.test(id)) continue;
      const modified = await this.modifiedAt(id, name);
      if (modified !== null && modified < before) old.push(id);
    }
    if (old.length === 0) return [];
    const rows = await this.prisma.attachmentFile.findMany({
      where: { id: { in: old } },
      select: { id: true },
    });
    const kept = new Set(rows.map((row) => row.id));
    return [...new Set(old.filter((id) => !kept.has(id)))];
  }

  async removeContent(id: string): Promise<void> {
    this.pathOf(id);
    if (await this.prisma.attachmentFile.findUnique({ where: { id }, select: { id: true } }))
      return;
    const refs = await this.prisma.blobRef.findMany({
      where: { scope: SCOPE, ownerKind: 'attachment', ownerId: id, role: CONTENT_ROLE },
      select: { digest: true },
    });
    await this.blobs.unref(SCOPE, ownerOf(id), CONTENT_ROLE);
    for (const { digest } of refs) await this.blobs.delete(SCOPE, digest);
    await this.removeLegacyContent(id);
  }

  private async removeLegacyContent(id: string): Promise<void> {
    const target = this.pathOf(id);
    for (const file of [target, `${target}.partial`]) {
      try {
        // eslint-disable-next-line security/detect-non-literal-fs-filename -- a validated uuid under the root
        await unlink(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(`work_tracking.attachment_settings:${this.leaseKey}`, holder, ttlMs);
  }

  releaseLease(holder: string): Promise<void> {
    return this.leases.release(`work_tracking.attachment_settings:${this.leaseKey}`, holder);
  }
}
