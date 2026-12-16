import { afterEach, beforeEach, describe, expect, it } from 'vitest';

export interface DatabaseTransactionProbe {
  write(value: number): Promise<void>;
  isolation(): Promise<string>;
}
export interface DatabaseTransactionsHarness {
  transaction<T>(
    work: (tx: DatabaseTransactionProbe) => Promise<T>,
    isolation?: 'Serializable',
  ): Promise<T>;
  values(): Promise<number[]>;
  close(): Promise<void>;
}

// Outcome baseline shared by the fake-backed driver and actual PostgreSQL.
// Both exercise Prisma's public interactive transaction lifecycle.
export function databaseTransactionsContract(
  name: string,
  create: () => Promise<DatabaseTransactionsHarness>,
): void {
  describe(`database transaction preservation — ${name}`, () => {
    let h: DatabaseTransactionsHarness;
    beforeEach(async () => {
      h = await create();
    });
    afterEach(async () => {
      await h.close();
    });

    it('commits writes and retains the callback result', async () => {
      expect(
        await h.transaction(async (tx) => {
          await tx.write(1);
          return 'delivered';
        }),
      ).toBe('delivered');
      expect(await h.values()).toEqual([1]);
    });

    it('rolls back writes when the callback requests rollback by throwing', async () => {
      const rollback = new Error('explicit rollback');
      await expect(
        h.transaction(async (tx) => {
          await tx.write(2);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect(await h.values()).toEqual([]);
    });

    it('preserves a thrown callback error and leaves the next borrower usable', async () => {
      const failure = new Error('callback failed');
      await expect(h.transaction(() => Promise.reject(failure))).rejects.toBe(failure);
      await h.transaction((tx) => tx.write(3));
      expect(await h.values()).toEqual([3]);
    });

    it('honors Serializable without changing the next default transaction isolation', async () => {
      await h.transaction(async (tx) => {
        expect(await tx.isolation()).toBe('serializable');
        await tx.write(4);
      }, 'Serializable');
      expect(await h.values()).toEqual([4]);
      expect(await h.transaction((tx) => tx.isolation())).toBe('read committed');
    });
  });
}
