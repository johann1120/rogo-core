import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ICodeMapRevisionStore } from '../../src/governance/core/code-map-driven-governance/CodeMapRevisionStore.port.js';

export interface CodeMapRevisionHarness {
  readonly port: ICodeMapRevisionStore;
  readonly repositoryId: string;
  inTransaction<T>(work: (transaction: unknown) => Promise<T>): Promise<T>;
  teardown?(): Promise<void>;
}

export function codeMapRevisionStoreContract(
  name: string,
  setup: () => Promise<CodeMapRevisionHarness>,
): void {
  describe(`Code map revision store — ${name}`, () => {
    let h: CodeMapRevisionHarness;
    beforeAll(async () => {
      h = await setup();
    });
    beforeEach(async () => {
      await h.port.remove(h.repositoryId);
    });
    afterAll(async () => {
      await h.port.remove(h.repositoryId);
      await h.teardown?.();
    });

    it('publishes one initial revision and reads it without retaining the compiled tree', async () => {
      expect(await h.port.current(h.repositoryId)).toBeNull();
      expect(await h.port.publish(h.repositoryId, 'a'.repeat(64), null)).toBe(true);
      expect(await h.port.current(h.repositoryId)).toEqual({
        repositoryId: h.repositoryId,
        version: 'a'.repeat(64),
        updatedAt: expect.any(Date),
      });
    });

    it('refuses stale publication and accepts the expected current revision', async () => {
      await h.port.publish(h.repositoryId, 'a'.repeat(64), null);
      expect(await h.port.publish(h.repositoryId, 'b'.repeat(64), null)).toBe(false);
      expect(await h.port.publish(h.repositoryId, 'b'.repeat(64), 'z'.repeat(64))).toBe(false);
      expect((await h.port.current(h.repositoryId))?.version).toBe('a'.repeat(64));
      expect(await h.port.publish(h.repositoryId, 'b'.repeat(64), 'a'.repeat(64))).toBe(true);
    });

    it('makes same-version publication idempotent even after a concurrent identical publish', async () => {
      await h.port.publish(h.repositoryId, 'a'.repeat(64), null);
      const first = await h.port.current(h.repositoryId);
      expect(await h.port.publish(h.repositoryId, 'a'.repeat(64), null)).toBe(true);
      expect(await h.port.publish(h.repositoryId, 'a'.repeat(64), 'stale')).toBe(true);
      expect(await h.port.current(h.repositoryId)).toEqual(first);
    });

    it('only one differing initial publication wins a race', async () => {
      const attempts = await Promise.all([
        h.port.publish(h.repositoryId, 'a'.repeat(64), null),
        h.port.publish(h.repositoryId, 'b'.repeat(64), null),
      ]);
      expect(attempts.filter(Boolean)).toHaveLength(1);
      const winner = attempts[0] ? 'a'.repeat(64) : 'b'.repeat(64);
      expect((await h.port.current(h.repositoryId))?.version).toBe(winner);
    });

    it('holds the current identity against another publication until its transaction ends', async () => {
      await h.port.publish(h.repositoryId, 'a'.repeat(64), null);
      let entered!: () => void;
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const transaction = h.inTransaction(async (tx) => {
        expect((await h.port.current(h.repositoryId, tx))?.version).toBe('a'.repeat(64));
        entered();
        await held;
      });
      await ready;
      const publication = h.port.publish(h.repositoryId, 'b'.repeat(64), 'a'.repeat(64));
      try {
        expect((await h.port.current(h.repositoryId))?.version).toBe('a'.repeat(64));
      } finally {
        release();
      }
      await transaction;
      expect(await publication).toBe(true);
      expect((await h.port.current(h.repositoryId))?.version).toBe('b'.repeat(64));
    });

    it('publishes inside the supplied transaction and rolls back a failed publication', async () => {
      await expect(
        h.inTransaction(async (tx) => {
          await h.port.publish(h.repositoryId, 'a'.repeat(64), null, tx);
          expect((await h.port.current(h.repositoryId, tx))?.version).toBe('a'.repeat(64));
          throw new Error('abort publication');
        }),
      ).rejects.toThrow('abort publication');
      expect(await h.port.current(h.repositoryId)).toBeNull();
      await h.inTransaction(async (tx) => {
        await h.port.publish(h.repositoryId, 'b'.repeat(64), null, tx);
      });
      expect((await h.port.current(h.repositoryId))?.version).toBe('b'.repeat(64));
    });

    it('removes the identity and refuses an expected revision that no longer exists', async () => {
      await h.port.publish(h.repositoryId, 'a'.repeat(64), null);
      await h.port.remove(h.repositoryId);
      await h.port.remove(h.repositoryId);
      expect(await h.port.current(h.repositoryId)).toBeNull();
      expect(await h.port.publish(h.repositoryId, 'b'.repeat(64), 'a'.repeat(64))).toBe(false);
    });
  });
}
