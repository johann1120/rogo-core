import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ISweepLeases } from '../../src/shared/core/ports/SweepLeases.port.js';

interface SweepLeaseHarness {
  leases: ISweepLeases;
  elapse(ms: number): Promise<void>;
  forget?(keys: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeSweepLeasesContract(
  name: string,
  make: () => Promise<SweepLeaseHarness>,
): void {
  describe(`SweepLeases contract — ${name}`, () => {
    let h: SweepLeaseHarness;
    const keys: string[] = [];
    const fresh = (): string => {
      const key = `contract/${randomUUID()}`;
      keys.push(key);
      return key;
    };
    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.forget?.(keys);
      await h.teardown?.();
    });

    it('admits exactly one of concurrent contenders for the same key', async () => {
      const key = fresh();
      const outcomes = await Promise.all(
        Array.from({ length: 8 }, (_, i) => h.leases.acquire(key, `holder-${i}`, 60_000)),
      );
      expect(outcomes.filter(Boolean)).toHaveLength(1);
    });

    it('allows same-holder re-entry and keeps unrelated keys independent', async () => {
      const key = fresh();
      expect(await h.leases.acquire(key, 'same', 60_000)).toBe(true);
      expect(await h.leases.acquire(key, 'same', 60_000)).toBe(true);
      expect(await h.leases.acquire(key, 'other', 60_000)).toBe(false);
      expect(await h.leases.acquire(fresh(), 'other', 60_000)).toBe(true);
    });

    it('takes over an expired lease and refuses the former holder until release', async () => {
      const key = fresh();
      expect(await h.leases.acquire(key, 'first', 5)).toBe(true);
      await h.elapse(15);
      expect(await h.leases.acquire(key, 'next', 60_000)).toBe(true);
      expect(await h.leases.acquire(key, 'first', 60_000)).toBe(false);
    });

    it('releases only its holder and makes the key available again', async () => {
      const key = fresh();
      expect(await h.leases.acquire(key, 'first', 60_000)).toBe(true);
      await h.leases.release(key, 'unrelated');
      expect(await h.leases.acquire(key, 'next', 60_000)).toBe(false);
      await h.leases.release(key, 'first');
      await h.leases.release(key, 'first');
      expect(await h.leases.acquire(key, 'next', 60_000)).toBe(true);
      await expect(h.leases.release(fresh(), 'missing')).resolves.toBeUndefined();
    });

    for (const ttl of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      it(`refuses invalid TTL ${String(ttl)} without claiming the lease`, async () => {
        const key = fresh();
        await expect(h.leases.acquire(key, 'invalid', ttl)).rejects.toThrow(/TTL/);
        expect(await h.leases.acquire(key, 'valid', 60_000)).toBe(true);
      });
    }
  });
}
