import type { PrismaClient } from '@prisma/client';
import type { SqlDriverAdapter, Transaction } from '@prisma/driver-adapter-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DisposalEvent, QueryBarrier } from '../_helpers/transaction-disposal-pg.js';

export interface TransactionDisposalHarness {
  adapter: SqlDriverAdapter;
  prisma: PrismaClient;
  write(tx: Transaction, value: number): Promise<void>;
  values(): Promise<number[]>;
  events: DisposalEvent[];
  waiting(): number;
  hold(): Promise<() => void>;
  failRollback(): void;
  breakConnection(): void;
  blockRollback(): QueryBarrier;
  closeFactory(): Promise<void>;
  close(): Promise<void>;
}
const sql = (text: string) => ({ sql: text, args: [], argTypes: [] });
async function isolation(tx: Transaction): Promise<unknown> {
  return (await tx.queryRaw(sql('SHOW transaction_isolation'))).rows[0]?.[0];
}
function turn(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

export function transactionDisposalContract(
  name: string,
  create: () => Promise<TransactionDisposalHarness>,
): void {
  describe(`transaction disposal — ${name}`, () => {
    let h: TransactionDisposalHarness;
    beforeEach(async () => {
      h = await create();
    });
    afterEach(async () => {
      await h.close();
    });

    it('commits once after engine-issued COMMIT and does not roll back the next committed borrower on late disposal', async () => {
      const first = await h.adapter.startTransaction();
      expect(first.options).toEqual({ usePhantomQuery: false });
      await h.write(first, 1);
      await first.executeRaw(sql('COMMIT'));
      await first.commit();
      const next = await h.adapter.startTransaction();
      await h.write(next, 2);
      await next.commit();
      const count = h.events.length;
      await Promise.all([first.rollback(), first.commit(), next.rollback()]);
      expect(h.events).toHaveLength(count);
      expect(await h.values()).toEqual([1, 2]);
      expect(h.events.filter((event) => event.sql === 'COMMIT')).toHaveLength(2);
      expect(h.events.filter((event) => event.sql === 'ROLLBACK')).toHaveLength(0);
    });

    it('releases once after engine-issued ROLLBACK without issuing a second terminal query', async () => {
      const tx = await h.adapter.startTransaction();
      await h.write(tx, 1);
      await tx.executeRaw(sql('ROLLBACK'));
      await Promise.all([tx.rollback(), tx.rollback()]);
      expect(await h.values()).toEqual([]);
      expect(h.events.filter((event) => event.sql === 'ROLLBACK')).toHaveLength(1);
      const releases = h.events.filter((event) => event.type === 'release');
      expect(releases.filter((event) => event.client === releases[0]?.client).length).toBe(2); // tx plus values read
    });

    it('preserves public savepoints and safely quoted savepoint identifiers', async () => {
      const tx = await h.adapter.startTransaction();
      const name = 'mixed " case 雪';
      expect(tx).toHaveProperty('createSavepoint', expect.any(Function));
      expect(tx).toHaveProperty('rollbackToSavepoint', expect.any(Function));
      expect(tx).toHaveProperty('releaseSavepoint', expect.any(Function));
      await h.write(tx, 1);
      await tx.createSavepoint?.(name);
      await h.write(tx, 2);
      await tx.rollbackToSavepoint?.(name);
      await h.write(tx, 3);
      await tx.releaseSavepoint?.(name);
      await tx.commit();
      expect(await h.values()).toEqual([1, 3]);
    });

    it('executes bare rollback while the client is still held and restores default isolation on reuse', async () => {
      const tx = await h.adapter.startTransaction('SERIALIZABLE');
      await h.write(tx, 1);
      await tx.rollback();
      const rollback = h.events.findIndex((event) => event.sql === 'ROLLBACK');
      const released = h.events.findIndex((event) => event.type === 'release');
      expect(rollback).toBeGreaterThan(-1);
      expect(released).toBeGreaterThan(rollback);
      const next = await h.adapter.startTransaction();
      expect(await isolation(next)).toBe('read committed');
      await next.rollback();
      expect(await h.values()).toEqual([]);
    });

    it('gives concurrent borrowers separate lifecycles and no uncommitted predecessor data', async () => {
      const first = await h.adapter.startTransaction();
      await h.write(first, 1);
      const pending = h.adapter.startTransaction('SERIALIZABLE');
      await vi.waitFor(() => {
        expect(h.waiting()).toBe(1);
      });
      await first.rollback();
      const second = await pending;
      expect(await isolation(second)).toBe('serializable');
      await h.write(second, 2);
      await second.commit();
      expect(await h.values()).toEqual([2]);
    });

    it('does not release a rollback client to the next borrower before cleanup completes', async () => {
      const first = await h.adapter.startTransaction();
      await h.write(first, 1);
      const barrier = h.blockRollback();
      const ending = first.rollback();
      await barrier.entered;
      const pending = h.adapter.startTransaction('SERIALIZABLE');
      try {
        await vi.waitFor(() => {
          expect(h.waiting()).toBe(1);
        });
        expect(h.events.filter((event) => event.type === 'release')).toHaveLength(0);
      } finally {
        barrier.release();
      }
      await ending;
      const next = await pending;
      expect(await isolation(next)).toBe('serializable');
      await next.rollback();
      expect(await h.values()).toEqual([]);
    });

    it('destroys a connection whose rollback fails and gives the next borrower a fresh client', async () => {
      const first = await h.adapter.startTransaction();
      await h.write(first, 1);
      const firstId = h.events.find((event) => event.sql === 'BEGIN')?.client;
      h.failRollback();
      await expect(first.rollback()).rejects.toBeInstanceOf(Error);
      expect(h.events.find((event) => event.type === 'release')).toMatchObject({
        client: firstId,
        destroyed: true,
      });
      const next = await h.adapter.startTransaction('SERIALIZABLE');
      const nextId = h.events.findLast((event) => event.sql === 'BEGIN')?.client;
      expect(nextId).not.toBe(firstId);
      await next.rollback();
      expect(await h.values()).toEqual([]);
    });

    it('destroys a client reported broken by its public error event', async () => {
      const tx = await h.adapter.startTransaction();
      h.breakConnection();
      await tx.rollback().catch(() => {
        /* failure is allowed for a reported broken connection */
      });
      expect(h.events.find((event) => event.type === 'release')).toMatchObject({ destroyed: true });
      const next = await h.adapter.startTransaction('SERIALIZABLE');
      await next.rollback();
    });

    it('drains in-progress cleanup during shutdown and makes repeated factory/transaction disposal harmless', async () => {
      const tx = await h.adapter.startTransaction();
      await h.write(tx, 1);
      const barrier = h.blockRollback();
      const ending = tx.rollback();
      await barrier.entered;
      let closed = false;
      const close = h.closeFactory().then(() => {
        closed = true;
      });
      try {
        await turn();
        expect(closed).toBe(false);
        expect(h.events.filter((event) => event.type === 'release')).toHaveLength(0);
      } finally {
        barrier.release();
      }
      await ending;
      await close;
      await Promise.all([h.closeFactory(), tx.rollback(), tx.commit(), h.adapter.dispose()]);
      expect(h.events.filter((event) => event.type === 'release')).toHaveLength(1);
      expect(await h.values()).toEqual([]);
      await expect(h.adapter.startTransaction()).rejects.toBeInstanceOf(Error);
    });

    it('destroys a connection reported broken while its rollback is still running', async () => {
      const tx = await h.adapter.startTransaction();
      const firstId = h.events.find((event) => event.sql === 'BEGIN')?.client;
      const barrier = h.blockRollback();
      const ending = tx.rollback();
      await barrier.entered;
      try {
        h.breakConnection();
      } finally {
        barrier.release();
      }
      await ending.catch(() => {
        /* a reported broken connection may reject cleanup */
      });
      expect(h.events.find((event) => event.type === 'release')).toMatchObject({
        client: firstId,
        destroyed: true,
      });
      const next = await h.adapter.startTransaction();
      expect(h.events.findLast((event) => event.sql === 'BEGIN')?.client).not.toBe(firstId);
      await next.rollback();
    });

    it('drains active ownership and refuses a connection acquired late during shutdown', async () => {
      const first = await h.adapter.startTransaction();
      await h.write(first, 1);
      const pending = h.adapter.startTransaction();
      const rejected = expect(pending).rejects.toBeInstanceOf(Error);
      await vi.waitFor(() => {
        expect(h.waiting()).toBe(1);
      });
      await h.closeFactory();
      await rejected;
      expect(h.events.filter((event) => event.sql === 'BEGIN')).toHaveLength(1);
      expect(await h.values()).toEqual([]);
      await first.rollback();
    });

    it('cleans a late acquisition discarded by Prisma after its actual maxWait timeout', async () => {
      await h.prisma.$connect();
      const release = await h.hold();
      const attempted = h.prisma.$transaction(() => Promise.resolve('must not run'), {
        maxWait: 15,
        timeout: 1000,
      });
      try {
        await expect(attempted).rejects.toThrow(/Unable to start a transaction|timed out/i);
      } finally {
        release();
      }
      await vi.waitFor(() => {
        expect(h.events.filter((event) => event.sql === 'ROLLBACK')).toHaveLength(1);
      });
      const answer = await h.prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRawUnsafe<{ transaction_isolation: string }[]>(
            'SHOW transaction_isolation',
          );
          return rows[0]?.transaction_isolation;
        },
        { isolationLevel: 'Serializable' },
      );
      expect(answer).toBe('serializable');
      expect(await h.values()).toEqual([]);
    });
  });
}
