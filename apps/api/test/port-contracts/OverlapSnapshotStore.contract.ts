import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OverlapSnapshot } from '../../src/dispatch/core/overlap-score/snapshot.js';
import type { IOverlapSnapshotStore } from '../../src/dispatch/core/ports/OverlapSnapshotStore.port.js';

export interface SnapshotHarness {
  store: IOverlapSnapshotStore;
  snapshot: OverlapSnapshot;
  inTransaction<T>(work: (transaction: unknown) => Promise<T>): Promise<T>;
  teardown?: () => Promise<void>;
}
export function overlapSnapshotStoreContract(
  name: string,
  setup: () => Promise<SnapshotHarness>,
): void {
  describe(`Immutable overlap snapshots — ${name}`, () => {
    let h: SnapshotHarness;
    beforeAll(async () => {
      h = await setup();
    });
    afterAll(async () => {
      await h.teardown?.();
    });
    it('joins its publication transaction and leaves no manifest when it rolls back', async () => {
      await expect(
        h.inTransaction(async (tx) => {
          await h.store.save(h.snapshot, tx);
          throw new Error('abort manifest');
        }),
      ).rejects.toThrow('abort manifest');
      expect(await h.store.get(h.snapshot.id)).toBeNull();
    });
    it('missing means unavailable; concurrent retries preserve one exact manifest', async () => {
      expect(await h.store.get(h.snapshot.id)).toBeNull();
      await Promise.all([h.store.save(h.snapshot), h.store.save(h.snapshot)]);
      expect(await h.store.get(h.snapshot.id)).toEqual(h.snapshot);
    });
    it('refuses a different manifest under an existing identity', async () => {
      await expect(h.store.save({ ...h.snapshot, codeMapVersion: 'mutated' })).rejects.toThrow(
        /immutable/i,
      );
      expect(await h.store.get(h.snapshot.id)).toEqual(h.snapshot);
    });
    it('returns independent values; caller edits cannot rewrite retained sources', async () => {
      const read = await h.store.get(h.snapshot.id);
      if (read === null) throw new Error('Missing retained snapshot');
      Object.assign(read, { codeMapVersion: 'caller edit' });
      expect(await h.store.get(h.snapshot.id)).toEqual(h.snapshot);
    });
    it('deletes only the owning CR, and repository deletion removes retained references', async () => {
      await h.store.removeForChangeRequest('00000000-0000-4000-8000-000000000000');
      expect(await h.store.get(h.snapshot.id)).toEqual(h.snapshot);
      await h.store.removeForChangeRequest(h.snapshot.changeRequestId);
      expect(await h.store.get(h.snapshot.id)).toBeNull();
      await h.store.save(h.snapshot);
      await h.store.removeForRepository(h.snapshot.repositoryId);
      expect(await h.store.get(h.snapshot.id)).toBeNull();
    });
  });
}
