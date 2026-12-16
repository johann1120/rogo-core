// The IHostedSessionStore port CONTRACT (_plans/mvp-rework/01-session-resume.md, Decision 1, steps
// 4 and 8): the session anchor's write is FENCED by the session lease, and a Redo finds a change
// request's keys. What any store must do over the lease store it is given (formerly pinned on
// Postgres only, by session-leases.prisma.e2e and hosted-sessions.prisma.e2e):
//
//   - a first fenced write creates the row, live, under its epoch; with the lease released, or
//     never taken, it writes nothing and creates nothing
//   - the old epoch's write is refused after its expiry, and after a takeover; the new holder's
//     lands, under its epoch, and the old one's earlier write is what stands until then
//   - `keysOfChangeRequest` lists the keys anchored on one change request, and no other's
//
// Run against `InMemoryHostedSessionStore` over `InMemorySessionLeaseStore` in `pnpm check`
// (HostedSessionStore.fake.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { featureSessionKey } from '../../src/agent-execution/core/domain/session-key.js';
import type { IHostedSessionStore } from '../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import type { ISessionLeaseStore } from '../../src/agent-execution/core/ports/SessionLease.port.js';

import {
  SESSION_LEASE_SHORT_TTL,
  SESSION_LEASE_TTL,
  sessionLeaseHolder,
} from './SessionLeaseStore.contract.js';

export interface HostedSessionStoreContractHarness {
  store: IHostedSessionStore;
  // The lease store `store` fences its anchor writes by.
  leases: ISessionLeaseStore;
  // Waits out `ms` of the clock the lease store reads expiry against.
  elapse(ms: number): Promise<void>;
  // Deletes the rows (anchors and leases) of the keys a case made.
  forget?(keys: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

const byKey = (x: string, y: string): number => x.localeCompare(y);

export function describeHostedSessionStoreContract(
  name: string,
  make: () => Promise<HostedSessionStoreContractHarness>,
): void {
  describe(`IHostedSessionStore contract — ${name}`, () => {
    let h: HostedSessionStoreContractHarness;
    const keys: string[] = [];
    const key = (): string => {
      const value = featureSessionKey('spec-hosted', randomUUID());
      keys.push(value);
      return value;
    };
    const TTL = SESSION_LEASE_TTL;
    const holder = sessionLeaseHolder;
    const pastExpiry = () => h.elapse(SESSION_LEASE_SHORT_TTL + 200);

    async function leased(k: string, run: string, ttlMs = TTL): Promise<number> {
      const grant = await h.leases.acquire(k, holder(run), ttlMs);
      if (grant === null) throw new Error(`the lease of ${k} is held`);
      return grant.epoch;
    }

    beforeAll(async () => {
      h = await make();
    });
    afterAll(async () => {
      await h.forget?.(keys);
      await h.teardown?.();
    });

    it('creates the row on a first fenced write, and nothing with the lease lost', async () => {
      const held = key();
      await leased(held, 'a');
      expect(await h.store.get(held)).toBeNull();
      expect(
        await h.store.writeAnchor(held, 1, { providerSessionId: 'p-1', driver: 'worker' }),
      ).toBe(true);
      expect(await h.store.get(held)).toMatchObject({
        key: held,
        status: 'live',
        providerSessionId: 'p-1',
        driver: 'worker',
        leaseEpoch: 1,
      });

      const lost = key();
      await leased(lost, 'a');
      expect(await h.leases.release(lost, 1)).toBe(true);
      expect(await h.store.writeAnchor(lost, 1, { providerSessionId: 'p-2' })).toBe(false);
      expect(await h.store.get(lost)).toBeNull();

      const never = key();
      expect(await h.store.writeAnchor(never, 1, { providerSessionId: 'p-3' })).toBe(false);
      expect(await h.store.get(never)).toBeNull();
    });

    it('refuses the old epoch its write after its expiry, before anyone acquires', async () => {
      const k = key();
      await leased(k, 'a', SESSION_LEASE_SHORT_TTL);
      expect(await h.store.writeAnchor(k, 1, { providerSessionId: 'mine' })).toBe(true);
      await pastExpiry();

      expect(await h.store.writeAnchor(k, 1, { providerSessionId: 'late' })).toBe(false);
      expect((await h.store.get(k))?.providerSessionId).toBe('mine');
    });

    it('refuses the old epoch its write after a takeover; the new holder’s lands under its epoch', async () => {
      const k = key();
      await leased(k, 'a', SESSION_LEASE_SHORT_TTL);
      expect(await h.store.writeAnchor(k, 1, { providerSessionId: 'mine' })).toBe(true);
      await pastExpiry();
      expect(await leased(k, 'b')).toBe(2);

      expect(await h.store.writeAnchor(k, 1, { providerSessionId: 'late' })).toBe(false);
      expect((await h.store.get(k))?.providerSessionId).toBe('mine');
      expect(await h.store.writeAnchor(k, 2, { providerSessionId: 'theirs' })).toBe(true);
      expect(await h.store.get(k)).toMatchObject({ providerSessionId: 'theirs', leaseEpoch: 2 });
      expect(await h.leases.release(k, 2)).toBe(true);
    });

    it("lists the keys anchored to one change request, and no other's", async () => {
      const cr = randomUUID();
      const other = randomUUID();
      const a = key();
      const b = key();
      const elsewhere = key();
      for (const [k, changeRequestId] of [
        [a, cr],
        [b, cr],
        [elsewhere, other],
      ] as const) {
        const epoch = await leased(k, 'r');
        expect(await h.store.writeAnchor(k, epoch, { driver: 'worker', changeRequestId })).toBe(
          true,
        );
      }

      expect((await h.store.keysOfChangeRequest(cr)).toSorted(byKey)).toEqual(
        [a, b].toSorted(byKey),
      );
      expect(await h.store.keysOfChangeRequest(other)).toEqual([elsewhere]);
      expect(await h.store.keysOfChangeRequest(randomUUID())).toEqual([]);
    });
  });
}
