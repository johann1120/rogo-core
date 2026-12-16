// The session lease's test seams (_plans/mvp-rework/01-session-resume.md, step 2): the timing
// arithmetic every holder runs on, and the in-memory lease store the unit and process specs break
// on purpose. The store must follow the Prisma statements' rules exactly (the e2e spec
// `session-leases.prisma.e2e.spec.ts` pins those against Postgres), or a spec on it proves
// nothing about production:
//
//   - one acquire wins a free key; a held key gives nothing; epoch + 1 on every acquire
//   - the previous row's released/expired times come back, and say expired vs released
//   - renew, release and isHeld need the epoch AND an unexpired, unreleased row
//   - failure injection: a throwing renew, a zero-row renew, once or until healed
//   - timings: the 20 s margin, the grant after a slow round trip, a set that loses the margin
//     refused; holders round-trip

import { describe, expect, it } from 'vitest';

import {
  assertLeaseTimings,
  grantAfter,
  holderOf,
  leaseMarginMs,
  parseHolder,
  SESSION_LEASE_TIMINGS,
  takeoverOf,
} from '../../../src/agent-execution/core/domain/session-lease.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  getSessionLeaseStore,
  registerSessionLeaseStore,
  resetSessionLeaseStore,
} from '../../../src/agent-execution/core/ports/SessionLease.port.js';

const TTL = 60_000;

function clocked(): { store: InMemorySessionLeaseStore; advance: (ms: number) => void } {
  let now = 1_000_000;
  const store = new InMemorySessionLeaseStore(() => now);
  return {
    store,
    advance: (ms) => {
      now += ms;
    },
  };
}

describe('session lease timings', () => {
  it('leave the child dead 20 s before the row expires', () => {
    expect(leaseMarginMs(SESSION_LEASE_TIMINGS)).toBe(20_000);
    expect(() => {
      assertLeaseTimings(SESSION_LEASE_TIMINGS);
    }).not.toThrow();
  });

  it('grant the time left after the renewal’s round trip, never less than zero', () => {
    expect(grantAfter(SESSION_LEASE_TIMINGS, 1000, 1000)).toBe(35_000);
    expect(grantAfter(SESSION_LEASE_TIMINGS, 1000, 4000)).toBe(32_000);
    expect(grantAfter(SESSION_LEASE_TIMINGS, 1000, 60_000)).toBe(0);
  });

  it('refuse a set whose margin is gone, or whose grant does not outlast a renewal', () => {
    expect(() => {
      assertLeaseTimings({ ...SESSION_LEASE_TIMINGS, grantMs: 56_000 });
    }).toThrow(/ttlMs \(60000\) must exceed grantMs \+ ladderMs/u);
    expect(() => {
      assertLeaseTimings({ ...SESSION_LEASE_TIMINGS, renewMs: 40_000 });
    }).toThrow(/renewMs/u);
    expect(() => {
      assertLeaseTimings({ ...SESSION_LEASE_TIMINGS, acquireWaitMs: 30_000 });
    }).toThrow(/acquireWaitMs/u);
  });

  it('a short set for the process specs keeps the same shape', () => {
    expect(() => {
      assertLeaseTimings({
        ttlMs: 1200,
        renewMs: 300,
        grantMs: 700,
        ladderMs: 100,
        acquireWaitMs: 1300,
        hostedOpenWaitMs: 200,
        acquirePollMs: 50,
        takeoverSettleMs: 60,
      });
    }).not.toThrow();
  });
});

describe('lease holders', () => {
  it('round-trip, and refuse a part that would split', () => {
    const holder = { driver: 'worker' as const, hostname: 'box', bootId: 'b1', runId: 'r1' };
    expect(holderOf(holder)).toBe('worker:box:b1:r1');
    expect(parseHolder('worker:box:b1:r1')).toEqual(holder);
    expect(parseHolder('robot:box:b1:r1')).toBeNull();
    expect(parseHolder('worker:box:b1')).toBeNull();
    expect(() => holderOf({ ...holder, hostname: 'a:b' })).toThrow(/contain no ':'/u);
  });

  it('say what an acquire took over', () => {
    expect(takeoverOf(null)).toBe('fresh');
    expect(takeoverOf({ releasedAt: null })).toBe('expired');
    expect(takeoverOf({ releasedAt: new Date() })).toBe('released');
  });
});

describe('InMemorySessionLeaseStore — the Prisma statements’ rules', () => {
  it('gives a free key to one acquire; a held key gives nothing', async () => {
    const { store } = clocked();
    const first = await store.acquire('step:a', 'worker:h:b:r1', TTL);
    expect(first).toMatchObject({ epoch: 1, previous: null, takeover: 'fresh' });
    expect(await store.acquire('step:a', 'api:h:b:r2', TTL)).toBeNull();
    expect((await store.read('step:a'))?.holder).toBe('worker:h:b:r1');
  });

  it('a released key is taken over clean; an expired one as expired; epoch + 1 each time', async () => {
    const { store, advance } = clocked();
    const one = await store.acquire('k', 'worker:h:b:r1', TTL);
    expect(await store.release('k', 1)).toBe(true);
    const two = await store.acquire('k', 'worker:h:b:r2', TTL);
    expect(two).toMatchObject({ epoch: 2, takeover: 'released' });
    expect(two?.previous?.releasedAt).toBeInstanceOf(Date);
    expect(two?.previous?.expiresAt).toEqual(one?.expiresAt);

    advance(TTL - 1);
    expect(await store.acquire('k', 'api:h:b:r3', TTL)).toBeNull();
    advance(2);
    const three = await store.acquire('k', 'api:h:b:r3', TTL);
    expect(three).toMatchObject({ epoch: 3, takeover: 'expired' });
    expect(three?.previous?.releasedAt).toBeNull();
  });

  it('renew, release and isHeld need the epoch and an unexpired, unreleased row', async () => {
    const { store, advance } = clocked();
    await store.acquire('k', 'worker:h:b:r1', TTL);
    expect(await store.renew('k', 2, TTL)).toBe(false);
    expect(await store.renew('k', 1, TTL)).toBe(true);
    expect(await store.isHeld('k', 1)).toBe(true);

    // Expired, and nobody took it yet: the old epoch can neither renew nor release it clean.
    advance(TTL + 1);
    expect(await store.isHeld('k', 1)).toBe(false);
    expect(await store.renew('k', 1, TTL)).toBe(false);
    expect(await store.release('k', 1)).toBe(false);
    expect((await store.read('k'))?.releasedAt).toBeNull();

    // Taken over: the old epoch is refused everything.
    const next = await store.acquire('k', 'api:h:b:r2', TTL);
    expect(next?.takeover).toBe('expired');
    expect(await store.renew('k', 1, TTL)).toBe(false);
    expect(await store.release('k', 1)).toBe(false);
    expect(store.holds('k', 1)).toBe(false);
    expect(store.holds('k', 2)).toBe(true);
  });

  it('fails a renew on request: once by throwing, once by finding no row, or until healed', async () => {
    const { store } = clocked();
    await store.acquire('k', 'worker:h:b:r1', TTL);
    store.failNext('renew', new Error('database is down'));
    await expect(store.renew('k', 1, TTL)).rejects.toThrow('database is down');
    store.failNext('renew', 'zero_rows');
    expect(await store.renew('k', 1, TTL)).toBe(false);
    expect(await store.renew('k', 1, TTL)).toBe(true);

    store.failAll('renew', new Error('still down'));
    await expect(store.renew('k', 1, TTL)).rejects.toThrow('still down');
    await expect(store.renew('k', 1, TTL)).rejects.toThrow('still down');
    store.heal('renew');
    expect(await store.renew('k', 1, TTL)).toBe(true);
  });
});

describe('the lease store’s wiring', () => {
  it('throws when nothing is wired, and answers with what is', () => {
    resetSessionLeaseStore();
    expect(() => getSessionLeaseStore()).toThrow(/No session lease store is wired/u);
    const store = new InMemorySessionLeaseStore();
    registerSessionLeaseStore(store);
    expect(getSessionLeaseStore()).toBe(store);
    resetSessionLeaseStore();
  });
});
