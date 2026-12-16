// The ISessionLeaseStore port CONTRACT (_plans/mvp-rework/01-session-resume.md, Decision 1): the
// right to drive a session key, with a fencing epoch. What any store must do, whatever holds the
// rows (formerly pinned on Postgres only, by session-leases.prisma.e2e):
//
//   - of ten concurrent acquires of one free key, exactly one wins, at epoch 1, fresh
//   - acquire hands back the replaced row's released_at / expires_at, and says what it took over:
//     a released lease is taken over clean at epoch + 1; a held key gives nothing
//   - a lease that ran past its TTL is taken by the next acquire at epoch + 1, as `expired`
//   - after the expiry and before anyone acquires, the old epoch can neither renew nor release,
//     and is not held — an expired lease is never marked clean
//   - after a takeover, the old epoch is refused renew and release; the new one releases
//
// The fenced anchor write against the same leases is HostedSessionStore.contract.ts. Run against
// `InMemorySessionLeaseStore` in `pnpm check` (SessionLeaseStore.fake.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { featureSessionKey } from '../../src/agent-execution/core/domain/session-key.js';
import type { ISessionLeaseStore } from '../../src/agent-execution/core/ports/SessionLease.port.js';

export interface SessionLeaseStoreContractHarness {
  leases: ISessionLeaseStore;
  // Waits out `ms` of the clock the store reads expiry against (the database's `now()`).
  elapse(ms: number): Promise<void>;
  // Deletes the rows of the keys a case made.
  forget?(keys: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

export const SESSION_LEASE_TTL = 60_000;
// Short enough to wait out on a real clock, long enough that the statements land inside it.
export const SESSION_LEASE_SHORT_TTL = 400;

export function sessionLeaseHolder(run: string): string {
  return `worker:spec-host:boot-1:${run}`;
}

export function describeSessionLeaseStoreContract(
  name: string,
  make: () => Promise<SessionLeaseStoreContractHarness>,
): void {
  describe(`ISessionLeaseStore contract — ${name}`, () => {
    let h: SessionLeaseStoreContractHarness;
    const keys: string[] = [];
    const key = (): string => {
      const value = featureSessionKey('spec-lease', randomUUID());
      keys.push(value);
      return value;
    };
    const pastExpiry = () => h.elapse(SESSION_LEASE_SHORT_TTL + 200);
    const TTL = SESSION_LEASE_TTL;
    const SHORT_TTL = SESSION_LEASE_SHORT_TTL;
    const holder = sessionLeaseHolder;

    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.forget?.(keys);
      await h.teardown?.();
    });

    it('lets exactly one of ten concurrent acquires win a free key', async () => {
      const k = key();
      const grants = await Promise.all(
        Array.from({ length: 10 }, (_, i) => h.leases.acquire(k, holder(`r${String(i)}`), TTL)),
      );
      const won = grants.filter((g) => g !== null);
      expect(won).toHaveLength(1);
      expect(won[0]).toMatchObject({ key: k, epoch: 1, previous: null, takeover: 'fresh' });
      const row = await h.leases.read(k);
      expect(row).toMatchObject({ epoch: 1, holder: won[0]?.holder, releasedAt: null });
    });

    it('hands back the replaced row: a released lease is taken over clean, epoch + 1', async () => {
      const k = key();
      const first = await h.leases.acquire(k, holder('a'), TTL);
      expect(await h.leases.release(k, 1)).toBe(true);
      const released = await h.leases.read(k);
      expect(released?.releasedAt).toBeInstanceOf(Date);

      const second = await h.leases.acquire(k, holder('b'), TTL);
      expect(second).toMatchObject({ epoch: 2, takeover: 'released', holder: holder('b') });
      expect(second?.previous?.releasedAt).toEqual(released?.releasedAt);
      expect(second?.previous?.expiresAt).toEqual(first?.expiresAt);
      // A held key gives nothing.
      expect(await h.leases.acquire(k, holder('c'), TTL)).toBeNull();
    });

    it('takes an expired lease at epoch + 1, as expired', async () => {
      const k = key();
      const first = await h.leases.acquire(k, holder('a'), SHORT_TTL);
      expect(await h.leases.acquire(k, holder('b'), TTL)).toBeNull();
      await pastExpiry();
      const next = await h.leases.acquire(k, holder('b'), TTL);
      expect(next).toMatchObject({ epoch: 2, takeover: 'expired' });
      expect(next?.previous).toEqual({ releasedAt: null, expiresAt: first?.expiresAt });
    });

    it('refuses the old epoch everything after its expiry, before anyone acquires', async () => {
      const k = key();
      await h.leases.acquire(k, holder('a'), SHORT_TTL);
      expect(await h.leases.renew(k, 1, SHORT_TTL)).toBe(true);
      expect(await h.leases.isHeld(k, 1)).toBe(true);
      await pastExpiry();

      expect(await h.leases.isHeld(k, 1)).toBe(false);
      expect(await h.leases.renew(k, 1, TTL)).toBe(false);
      expect(await h.leases.release(k, 1)).toBe(false);
      // Never marked clean: the next acquire still counts it as expired.
      expect((await h.leases.read(k))?.releasedAt).toBeNull();
      expect((await h.leases.acquire(k, holder('b'), TTL))?.takeover).toBe('expired');
    });

    it('refuses the old epoch everything after a takeover', async () => {
      const k = key();
      await h.leases.acquire(k, holder('a'), SHORT_TTL);
      await pastExpiry();
      expect((await h.leases.acquire(k, holder('b'), TTL))?.epoch).toBe(2);

      expect(await h.leases.isHeld(k, 1)).toBe(false);
      expect(await h.leases.renew(k, 1, TTL)).toBe(false);
      expect(await h.leases.release(k, 1)).toBe(false);
      expect(await h.leases.isHeld(k, 2)).toBe(true);
      expect(await h.leases.release(k, 2)).toBe(true);
      expect(await h.leases.isHeld(k, 2)).toBe(false);
    });

    it('reads nothing for a key never leased', async () => {
      expect(await h.leases.read(key())).toBeNull();
    });
  });
}
