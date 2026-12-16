import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { canonicalJson, sha256 } from '../../src/shared/core/domain/content-digest.js';
import type {
  BlobOwner,
  BlobValue,
  IBlobStore,
} from '../../src/shared/core/ports/BlobStore.port.js';

interface BlobStoreHarness<Transaction> {
  blobs: IBlobStore<Transaction>;
  transaction<T>(run: (tx: Transaction) => Promise<T>): Promise<T>;
  // Prisma proves the DELETE really reached a database lock before releasing the reference.
  waitForDeleteBlocked?(): Promise<void>;
  forget?(scopes: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

const owner = (): BlobOwner => ({ kind: 'contract', id: randomUUID() });
const digestOf = (value: BlobValue): string =>
  sha256(value instanceof Uint8Array ? value : canonicalJson(value));

export function describeBlobStoreContract<Transaction>(
  name: string,
  makeHarness: () => Promise<BlobStoreHarness<Transaction>>,
): void {
  describe(`BlobStore contract — ${name}`, () => {
    let harness: BlobStoreHarness<Transaction>;
    let blobs: IBlobStore<Transaction>;
    const scopes: string[] = [];
    const scope = (): string => {
      const value = `contract-${randomUUID()}`;
      scopes.push(value);
      return value;
    };
    const put = async (s: string, value: BlobValue): Promise<string> => {
      const digest = digestOf(value);
      await blobs.put(s, digest, value, 'contract');
      return digest;
    };

    beforeAll(async () => {
      harness = await makeHarness();
      blobs = harness.blobs;
    });
    afterAll(async () => {
      await harness.forget?.(scopes);
      await harness.teardown?.();
    });

    it('round-trips canonical JSON and exposes metadata without the body', async () => {
      const s = scope();
      const value = { z: [1, null, false], a: { z: '𝌆', a: randomUUID() } };
      const digest = await put(s, value);
      const row = await blobs.get(s, digest);
      expect(row).toMatchObject({
        scope: s,
        digest,
        kind: 'contract',
        encoding: 'json',
        bytes: Buffer.byteLength(canonicalJson(value)),
        value,
      });
      expect(row?.createdAt).toBeInstanceOf(Date);
      expect(await blobs.stat(s, digest)).toEqual({
        scope: s,
        digest,
        kind: 'contract',
        encoding: 'json',
        bytes: Buffer.byteLength(canonicalJson(value)),
        createdAt: row?.createdAt,
      });
    });

    it('round-trips arbitrary binary bytes, compressed only in storage', async () => {
      const s = scope();
      const value = new Uint8Array([0, 255, 128, ...Buffer.from(randomUUID())]);
      const digest = await put(s, value);
      expect(await blobs.get(s, digest)).toMatchObject({
        encoding: 'gzip',
        bytes: value.byteLength,
        value,
      });
    });

    it('round-trips JSON null and empty binary content', async () => {
      const s = scope();
      for (const value of [null, new Uint8Array()]) {
        const digest = await put(s, value);
        expect((await blobs.get(s, digest))?.value).toEqual(value);
      }
    });

    it('rejects a digest that does not describe the content', async () => {
      const s = scope();
      const digest = sha256('wrong');
      await expect(blobs.put(s, digest, { actual: 'content' }, 'contract')).rejects.toThrow(
        /digest/,
      );
      expect(await blobs.get(s, digest)).toBeNull();
    });

    it('keeps the first kind and creation time on a repeated put', async () => {
      const s = scope();
      const value = { unique: randomUUID(), b: 2, a: 1 };
      const digest = await put(s, value);
      const first = await blobs.get(s, digest);
      await blobs.put(s, digest, { a: 1, b: 2, unique: value.unique }, 'another-kind');
      expect(await blobs.get(s, digest)).toEqual(first);
    });

    it('preserves the same content when JSON and raw bytes have one digest', async () => {
      for (const binaryFirst of [false, true]) {
        const s = scope();
        const json = { unique: randomUUID(), message: 'same bytes' };
        const bytes = new Uint8Array(Buffer.from(canonicalJson(json)));
        const digest = await put(s, binaryFirst ? bytes : json);
        await blobs.put(s, digest, binaryFirst ? json : bytes, 'other');
        const stored = await blobs.get(s, digest);
        const value = stored?.value;
        expect(
          value instanceof Uint8Array ? Buffer.from(value).toString('utf8') : canonicalJson(value),
        ).toBe(canonicalJson(json));
        expect(stored?.encoding).toBe(binaryFirst ? 'gzip' : 'json');
      }
    });

    it('isolates equal digests and references in different owner scopes', async () => {
      const a = scope();
      const b = scope();
      const value = { unique: randomUUID() };
      const digest = await put(a, value);
      await put(b, value);
      const own = owner();
      await harness.transaction((tx) => blobs.refIn(tx, a, own, 'evidence', digest));
      expect(await blobs.delete(b, digest)).toBe(true);
      expect(await blobs.get(a, digest)).not.toBeNull();
      expect(await blobs.delete(a, digest)).toBe(false);
      await blobs.unref(b, own);
      expect(await blobs.delete(a, digest)).toBe(false);
      await blobs.unref(a, own);
      expect(await blobs.delete(a, digest)).toBe(true);
    });

    it('keeps every owner, role and revision reference until explicitly removed', async () => {
      const s = scope();
      const a = owner();
      const b = owner();
      const first = await put(s, { unique: randomUUID() });
      const second = await put(s, { unique: randomUUID() });
      await harness.transaction(async (tx) => {
        await blobs.refIn(tx, s, a, 'document', first);
        await blobs.refIn(tx, s, a, 'document', first);
        await blobs.refIn(tx, s, a, 'document', second);
        await blobs.refIn(tx, s, a, 'evidence', first);
        await blobs.refIn(tx, s, b, 'document', first);
      });
      await blobs.unref(s, a, 'document', first);
      expect(await blobs.delete(s, first)).toBe(false);
      expect(await blobs.delete(s, second)).toBe(false);
      await blobs.unref(s, a, 'evidence');
      expect(await blobs.delete(s, first)).toBe(false);
      await blobs.unref(s, b);
      expect(await blobs.delete(s, first)).toBe(true);
      await blobs.unref(s, a);
      expect(await blobs.delete(s, second)).toBe(true);
    });

    it('rolls a reference back with a failed owner transaction', async () => {
      const s = scope();
      const digest = await put(s, { unique: randomUUID() });
      await expect(
        harness.transaction(async (tx) => {
          await blobs.refIn(tx, s, owner(), 'document', digest);
          throw new Error('owner write failed');
        }),
      ).rejects.toThrow('owner write failed');
      expect(await blobs.delete(s, digest)).toBe(true);
    });

    it('refuses references to missing content', async () => {
      await expect(
        harness.transaction((tx) =>
          blobs.refIn(tx, scope(), owner(), 'document', sha256(randomUUID())),
        ),
      ).rejects.toThrow();
    });

    for (const commit of [true, false]) {
      it(`waits for a concurrent reference to ${commit ? 'commit and protects its bytes' : 'roll back before deleting'}`, async () => {
        const s = scope();
        const digest = await put(s, { unique: randomUUID() });
        let release!: () => void;
        let entered!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        const inside = new Promise<void>((resolve) => {
          entered = resolve;
        });
        const transaction = harness.transaction(async (tx) => {
          await blobs.refIn(tx, s, owner(), 'document', digest);
          entered();
          await held;
          if (!commit) throw new Error('rollback reference');
        });
        // Attach rejection handling before another asynchronous action can reject it.
        const outcome = transaction.then(
          () => 'committed',
          () => 'rolled back',
        );
        await inside;
        const deleting = blobs.delete(s, digest);
        try {
          await harness.waitForDeleteBlocked?.();
        } finally {
          release();
        }
        expect(await outcome).toBe(commit ? 'committed' : 'rolled back');
        expect(await deleting).toBe(!commit);
        expect(await blobs.get(s, digest)).toEqual(commit ? expect.any(Object) : null);
      });
    }

    it('keeps one winner when a delete is started before a concurrent reference', async () => {
      const s = scope();
      const digest = await put(s, { unique: randomUUID() });
      const deleting = blobs.delete(s, digest);
      const referencing = harness.transaction((tx) =>
        blobs.refIn(tx, s, owner(), 'document', digest),
      );
      const [deleted, referenced] = await Promise.allSettled([deleting, referencing]);
      expect(deleted.status).toBe('fulfilled');
      if (deleted.status !== 'fulfilled') throw deleted.reason;
      expect(referenced.status).toBe(deleted.value ? 'rejected' : 'fulfilled');
      expect(await blobs.get(s, digest)).toEqual(deleted.value ? null : expect.any(Object));
    });

    it('returns independent body copies and reports missing content consistently', async () => {
      const s = scope();
      const bytes = new Uint8Array([1, 2, 3]);
      const digest = await put(s, bytes);
      bytes[0] = 9;
      const read = await blobs.get(s, digest);
      if (read?.value instanceof Uint8Array) read.value[1] = 9;
      expect((await blobs.get(s, digest))?.value).toEqual(new Uint8Array([1, 2, 3]));
      expect(await blobs.delete(s, digest)).toBe(true);
      expect(await blobs.delete(s, digest)).toBe(false);
      expect(await blobs.get(s, digest)).toBeNull();
      expect(await blobs.stat(s, digest)).toBeNull();
    });
  });
}
