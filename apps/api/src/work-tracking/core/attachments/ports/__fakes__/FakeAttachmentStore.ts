// Attachments in memory, kept to what Postgres and the disk keep: rows, links unique per file and
// owner, bytes by id, and one lease.

import type {
  AttachmentFile,
  AttachmentOwner,
  LinkedAttachmentFile,
} from '../../../ports/Attachments.port.js';
import type { AttachmentStore, LinkOutcome, NewAttachment } from '../AttachmentStore.port.js';

interface FakeLink {
  attachmentId: string;
  owner: AttachmentOwner;
  seq: number;
  linkedAt: Date;
}

const sameOwner = (a: AttachmentOwner, b: AttachmentOwner): boolean =>
  a.kind === b.kind && a.id === b.id;

export class FakeAttachmentStore implements AttachmentStore {
  readonly files = new Map<string, AttachmentFile>();
  // Bytes by id, with when they were written: what the disk holds.
  readonly contents = new Map<string, { content: Buffer; writtenAt: Date }>();
  readonly links: FakeLink[] = [];
  private seq = 0;
  private lease: { holder: string; until: number } | null = null;

  create(file: NewAttachment, content: Buffer): Promise<AttachmentFile> {
    const now = new Date();
    this.contents.set(file.id, { content: Buffer.from(content), writtenAt: now });
    const row: AttachmentFile = { ...file, createdAt: now, unreferencedSince: now };
    this.files.set(file.id, row);
    return Promise.resolve({ ...row });
  }

  get(id: string): Promise<AttachmentFile | null> {
    const row = this.files.get(id);
    return Promise.resolve(row === undefined ? null : { ...row });
  }

  getMany(ids: readonly string[]): Promise<AttachmentFile[]> {
    return Promise.resolve(
      [...new Set(ids)].flatMap((id) => {
        const row = this.files.get(id);
        return row === undefined ? [] : [{ ...row }];
      }),
    );
  }

  content(id: string): Promise<Buffer | null> {
    const stored = this.contents.get(id);
    return Promise.resolve(stored === undefined ? null : Buffer.from(stored.content));
  }

  ownersOf(id: string): Promise<AttachmentOwner[]> {
    return Promise.resolve(
      this.links.filter((link) => link.attachmentId === id).map((link) => ({ ...link.owner })),
    );
  }

  ofOwner(owner: AttachmentOwner): Promise<LinkedAttachmentFile[]> {
    const rows = this.links
      .filter((link) => sameOwner(link.owner, owner))
      .toSorted((a, b) => a.seq - b.seq)
      .flatMap((link) => {
        const row = this.files.get(link.attachmentId);
        return row === undefined ? [] : [{ ...row, linkedAt: new Date(link.linkedAt) }];
      });
    return Promise.resolve(rows);
  }

  link(
    customerId: string,
    owner: AttachmentOwner,
    ids: readonly string[],
    max: number,
  ): Promise<LinkOutcome> {
    const wanted = [...new Set(ids)];
    const missing = wanted.filter((id) => this.files.get(id)?.customerId !== customerId);
    if (missing.length > 0) return Promise.resolve({ ok: false, missing });
    const held = new Set(
      this.links.filter((link) => sameOwner(link.owner, owner)).map((link) => link.attachmentId),
    );
    const after = new Set([...held, ...wanted]).size;
    if (after > max) return Promise.resolve({ ok: false, tooMany: after });
    for (const id of wanted) {
      if (!held.has(id)) {
        this.seq += 1;
        this.links.push({
          attachmentId: id,
          owner: { ...owner },
          seq: this.seq,
          linkedAt: new Date(),
        });
      }
      const row = this.files.get(id);
      if (row !== undefined) row.unreferencedSince = null;
    }
    return Promise.resolve({ ok: true });
  }

  unlink(owner: AttachmentOwner, ids: readonly string[] | undefined, now: Date): Promise<void> {
    const touched = new Set<string>();
    for (let n = this.links.length - 1; n >= 0; n -= 1) {
      const link = this.links.at(n);
      if (link === undefined || !sameOwner(link.owner, owner)) continue;
      if (ids !== undefined && !ids.includes(link.attachmentId)) continue;
      this.links.splice(n, 1);
      touched.add(link.attachmentId);
    }
    for (const id of touched) {
      const row = this.files.get(id);
      if (row !== undefined && !this.links.some((link) => link.attachmentId === id)) {
        row.unreferencedSince = now;
      }
    }
    return Promise.resolve();
  }

  async unlinkHeldBefore(ownerKind: string, before: Date, now: Date): Promise<void> {
    const old = this.links.filter(
      (link) => link.owner.kind === ownerKind && link.linkedAt < before,
    );
    for (const link of old) await this.unlink(link.owner, [link.attachmentId], now);
  }

  remove(id: string): Promise<'removed' | 'linked' | 'missing'> {
    if (!this.files.has(id)) return Promise.resolve('missing');
    if (this.links.some((link) => link.attachmentId === id)) return Promise.resolve('linked');
    this.files.delete(id);
    this.contents.delete(id);
    return Promise.resolve('removed');
  }

  unreferencedBefore(before: Date, limit: number): Promise<string[]> {
    const ids = [...this.files.values()]
      .filter((row) => row.unreferencedSince !== null && row.unreferencedSince < before)
      .toSorted(
        (a, b) => (a.unreferencedSince?.getTime() ?? 0) - (b.unreferencedSince?.getTime() ?? 0),
      )
      .slice(0, limit)
      .map((row) => row.id);
    return Promise.resolve(ids);
  }

  // This fake has no legacy disk or independent blob store; orphan bytes are its contents map.
  migrateLegacyContent(_limit: number): Promise<number> {
    return Promise.resolve(0);
  }

  collectOrphanBlobs(_before: Date): Promise<number> {
    return Promise.resolve(0);
  }

  orphanContent(before: Date): Promise<string[]> {
    const ids = [...this.contents.entries()]
      .filter(([id, stored]) => !this.files.has(id) && stored.writtenAt < before)
      .map(([id]) => id);
    return Promise.resolve(ids);
  }

  removeContent(id: string): Promise<void> {
    this.contents.delete(id);
    return Promise.resolve();
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    if (this.lease !== null && this.lease.until > now && this.lease.holder !== holder) {
      return Promise.resolve(false);
    }
    this.lease = { holder, until: now + ttlMs };
    return Promise.resolve(true);
  }

  releaseLease(holder: string): Promise<void> {
    if (this.lease?.holder === holder) this.lease = null;
    return Promise.resolve();
  }
}
