// The attachments store CONTRACT (_plans/target-chat-and-attachments.md, 1.4): bytes and rows kept
// together, links idempotent and unique per file and owner, a link only to a file of the customer
// and under the owner's limit, `unreferenced_since` set and cleared by the links, a linked file
// never removed, and the sweep's reads — files unreferenced since before a time, bytes with no
// row. Run over the fake in `pnpm check` (AttachmentStore.fake.spec.ts) and over Prisma on the e2e
// database (test/e2e/work-tracking/attachment-store.contract.e2e.spec.ts). Every row is under a fresh customer
// and owner, so a shared database's other rows are never read.

import { createHash, randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type {
  AttachmentStore,
  NewAttachment,
} from '../../src/work-tracking/core/attachments/ports/AttachmentStore.port.js';
import type {
  AttachmentFile,
  AttachmentOwner,
} from '../../src/work-tracking/core/ports/Attachments.port.js';

export interface AttachmentStoreContractHarness {
  store: AttachmentStore;
  // Removes these files, rows and bytes.
  reset(ids: string[]): Promise<void>;
  // Puts bytes with no row, as an upload that died between its two writes leaves them, written
  // at `at`.
  orphanBytes(id: string, at: Date): Promise<void>;
  teardown?(): Promise<void>;
}

// Ids in one order, for comparing what an owner holds as a set.
function byId(x: string, y: string): number {
  return x.localeCompare(y);
}

const PNG = Buffer.from('89504e470d0a1a0a010203', 'hex');
const FUTURE = (): Date => new Date(Date.now() + 60_000);

const byText = (a: string, b: string) => a.localeCompare(b);

export function describeAttachmentStoreContract(
  name: string,
  factory: () => Promise<AttachmentStoreContractHarness>,
): void {
  describe(`AttachmentStore contract — ${name}`, () => {
    let h: AttachmentStoreContractHarness;
    let added: string[] = [];
    let customerId: string;
    let owner: AttachmentOwner;

    function aFile(over: Partial<NewAttachment> = {}): NewAttachment {
      return {
        id: randomUUID(),
        customerId,
        filename: 'shot.png',
        contentType: 'image/png',
        bytes: PNG.byteLength,
        sha256: createHash('sha256').update(PNG).digest('hex'),
        createdBy: 'ada@example.com',
        ...over,
      };
    }

    async function add(over: Partial<NewAttachment> = {}, content = PNG): Promise<AttachmentFile> {
      const file = await h.store.create(aFile(over), content);
      added.push(file.id);
      return file;
    }

    beforeAll(async () => {
      h = await factory();
    });

    beforeEach(() => {
      customerId = randomUUID();
      owner = { kind: 'work_item', id: randomUUID() };
    });

    afterEach(async () => {
      await h.reset(added);
      added = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('keeps the row and the bytes, unreferenced from the upload', async () => {
      const file = await add();
      expect(file).toMatchObject({
        customerId,
        filename: 'shot.png',
        contentType: 'image/png',
        bytes: PNG.byteLength,
        createdBy: 'ada@example.com',
      });
      expect(file.unreferencedSince).toBeInstanceOf(Date);
      expect(await h.store.get(file.id)).toEqual(file);
      expect(await h.store.content(file.id)).toEqual(PNG);
    });

    it('reads several files at once, leaving out ids with no file', async () => {
      const one = await add();
      const two = await add();
      const found = await h.store.getMany([two.id, randomUUID(), one.id, two.id, 'not-an-id']);
      expect(found.map((file) => file.id).toSorted(byText)).toEqual(
        [one.id, two.id].toSorted(byText),
      );
      expect(found.find((file) => file.id === one.id)).toEqual(one);
      expect(await h.store.getMany([])).toEqual([]);
    });

    it('answers null for a file that is not there', async () => {
      const id = randomUUID();
      expect(await h.store.get(id)).toBeNull();
      expect(await h.store.content(id)).toBeNull();
    });

    it('links idempotently, in link order, and clears unreferenced_since', async () => {
      const a = await add();
      const b = await add({ filename: 'b.png' });
      expect(await h.store.link(customerId, owner, [a.id], 20)).toEqual({ ok: true });
      expect(await h.store.link(customerId, owner, [b.id, a.id], 20)).toEqual({ ok: true });
      const files = await h.store.ofOwner(owner);
      expect(files.map((f) => f.id)).toEqual([a.id, b.id]);
      expect(files.every((f) => f.unreferencedSince === null)).toBe(true);
    });

    it('links one file to several owners', async () => {
      const a = await add();
      const chat: AttachmentOwner = { kind: 'target_chat', id: randomUUID() };
      await h.store.link(customerId, owner, [a.id], 20);
      await h.store.link(customerId, chat, [a.id], 20);
      expect((await h.store.ofOwner(chat)).map((f) => f.id)).toEqual([a.id]);
      await h.store.unlink(chat, undefined, new Date());
      // Still the work item's: referenced.
      expect((await h.store.get(a.id))?.unreferencedSince).toBeNull();
    });

    it('publishes every owner and owner link time independently of upload time; retries keep link time', async () => {
      const file = await add();
      expect(await h.store.ownersOf(file.id)).toEqual([]);
      await h.store.link(customerId, owner, [file.id], 20);
      const first = (await h.store.ofOwner(owner))[0];
      expect(first?.linkedAt).toBeInstanceOf(Date);
      expect(first?.createdAt).toEqual(file.createdAt);
      expect(first?.linkedAt.getTime()).toBeGreaterThanOrEqual(file.createdAt.getTime());
      await h.store.link(customerId, owner, [file.id], 20);
      expect((await h.store.ofOwner(owner))[0]?.linkedAt).toEqual(first?.linkedAt);
      const other = { kind: 'feature' as const, id: randomUUID() };
      await h.store.link(customerId, other, [file.id], 20);
      expect(await h.store.ownersOf(file.id)).toEqual(expect.arrayContaining([owner, other]));
      await h.store.unlink(owner, undefined, new Date());
      expect(await h.store.ownersOf(file.id)).toEqual([other]);
      expect(await h.store.ownersOf(randomUUID())).toEqual([]);
    });

    it('refuses a file of another customer, or none, and links nothing', async () => {
      const mine = await add();
      const theirs = await add({ customerId: randomUUID() });
      const ghost = randomUUID();
      expect(await h.store.link(customerId, owner, [mine.id, theirs.id, ghost], 20)).toEqual({
        ok: false,
        missing: [theirs.id, ghost],
      });
      expect(await h.store.ofOwner(owner)).toEqual([]);
    });

    it('refuses a link past the limit and links nothing', async () => {
      const a = await add();
      const b = await add();
      const c = await add();
      await h.store.link(customerId, owner, [a.id, b.id], 2);
      expect(await h.store.link(customerId, owner, [a.id, c.id], 2)).toEqual({
        ok: false,
        tooMany: 3,
      });
      // The two it held, and only those. Compared as a set: one `link` call writes both links
      // in one transaction, so they share a `linkedAt`, and the store breaks that tie by id —
      // a random UUID — which made an order-sensitive assertion fail one run in two.
      expect((await h.store.ofOwner(owner)).map((f) => f.id).toSorted(byId)).toEqual(
        [a.id, b.id].toSorted(byId),
      );
      // Relinking what it holds is within the limit.
      expect(await h.store.link(customerId, owner, [b.id], 2)).toEqual({ ok: true });
    });

    it('unlinks some or all, a file left with none unreferenced from then', async () => {
      const a = await add();
      const b = await add();
      await h.store.link(customerId, owner, [a.id, b.id], 20);
      const at = new Date('2026-10-07T12:00:00Z');
      await h.store.unlink(owner, [a.id], at);
      expect((await h.store.ofOwner(owner)).map((f) => f.id)).toEqual([b.id]);
      expect((await h.store.get(a.id))?.unreferencedSince).toEqual(at);
      await h.store.unlink(owner, undefined, at);
      expect(await h.store.ofOwner(owner)).toEqual([]);
      expect((await h.store.get(b.id))?.unreferencedSince).toEqual(at);
    });

    it('lets go of links of one owner kind made before a time, and of no other', async () => {
      const a = await add();
      const b = await add();
      const held = { kind: 'plan_check' as const, id: randomUUID() };
      await h.store.link(customerId, held, [a.id, b.id], 20);
      await h.store.link(customerId, owner, [b.id], 20);
      const at = new Date();
      await h.store.unlinkHeldBefore('plan_check', new Date(at.getTime() - 60_000), at);
      expect(await h.store.ofOwner(held)).toHaveLength(2);
      await h.store.unlinkHeldBefore('plan_check', new Date(at.getTime() + 60_000), at);
      expect(await h.store.ofOwner(held)).toEqual([]);
      expect((await h.store.get(a.id))?.unreferencedSince).toEqual(at);
      expect((await h.store.get(b.id))?.unreferencedSince).toBeNull();
      expect(await h.store.ofOwner(owner)).toHaveLength(1);
    });

    it('removes an unlinked file, row and bytes; refuses a linked one', async () => {
      const a = await add();
      const b = await add();
      await h.store.link(customerId, owner, [b.id], 20);
      expect(await h.store.remove(a.id)).toBe('removed');
      expect(await h.store.get(a.id)).toBeNull();
      expect(await h.store.content(a.id)).toBeNull();
      expect(await h.store.remove(b.id)).toBe('linked');
      expect(await h.store.content(b.id)).toEqual(PNG);
      expect(await h.store.remove(randomUUID())).toBe('missing');
    });

    it('reads the files unreferenced since before a time, never a linked one', async () => {
      const loose = await add();
      const kept = await add();
      await h.store.link(customerId, owner, [kept.id], 20);
      const due = await h.store.unreferencedBefore(FUTURE(), 10_000);
      expect(due).toContain(loose.id);
      expect(due).not.toContain(kept.id);
      expect(await h.store.unreferencedBefore(new Date(0), 10)).not.toContain(loose.id);
    });

    it('finds bytes with no row written before a time, and removes them', async () => {
      const kept = await add();
      const orphan = randomUUID();
      await h.orphanBytes(orphan, new Date(Date.now() - 2 * 60 * 60_000));
      added.push(orphan);
      const found = await h.store.orphanContent(new Date(Date.now() - 60 * 60_000));
      expect(found).toContain(orphan);
      expect(found).not.toContain(kept.id);
      expect(await h.store.orphanContent(new Date(Date.now() - 3 * 60 * 60_000))).not.toContain(
        orphan,
      );
      await h.store.removeContent(orphan);
      expect(await h.store.orphanContent(FUTURE())).not.toContain(orphan);
    });

    it('lets one holder take the lease until it is released or expires', async () => {
      const a = `holder-${randomUUID()}`;
      const b = `holder-${randomUUID()}`;
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      expect(await h.store.takeLease(b, 60_000)).toBe(false);
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      await h.store.releaseLease(a);
      expect(await h.store.takeLease(b, 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      await h.store.releaseLease(a);
    });
  });
}
