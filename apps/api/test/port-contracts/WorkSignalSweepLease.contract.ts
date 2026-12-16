// The WorkSignalSweepLease port CONTRACT (_plans/work-tracking-agent-interface.md, 4.2): one
// holder at a time — a free lease is taken, a held one refused to anyone else, retaken by its own
// holder, taken by another once it lapses, and freed by its holder's release and no one else's.
// Run against the fake in `pnpm check` (WorkSignalSweepLease.fake.spec.ts) and against Postgres on
// the e2e database (test/e2e/work-tracking/work-signal-sweep-lease.contract.e2e.spec.ts).
//
// Every case gets a lease of its own (`fresh()`), so no case sees another's holder.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { WorkSignalSweepLease } from '../../src/work-tracking/core/agent-interface/signals.js';

export interface WorkSignalSweepLeaseContractHarness {
  // A lease no other case or run uses, not yet taken by anyone.
  fresh(): Promise<WorkSignalSweepLease>;
  // Waits out `ms` of the clock the lease lapses by.
  elapse(ms: number): Promise<void>;
  teardown?(): Promise<void>;
}

// Long enough that no case outlives it.
const HELD = 60_000;
// Short enough to wait out, and the wait well past it (a real database's clock).
const BRIEF = 50;
const PAST_BRIEF = 250;

export function describeWorkSignalSweepLeaseContract(
  name: string,
  factory: () => Promise<WorkSignalSweepLeaseContractHarness>,
): void {
  describe(`WorkSignalSweepLease contract — ${name}`, () => {
    let h: WorkSignalSweepLeaseContractHarness;

    beforeAll(async () => {
      h = await factory();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('a holder takes a free lease', async () => {
      const lease = await h.fresh();
      expect(await lease.take('api-a', HELD)).toBe(true);
    });

    it('a second holder is refused while it is held, and the refusal leaves the first holding it', async () => {
      const lease = await h.fresh();
      expect(await lease.take('api-a', HELD)).toBe(true);
      expect(await lease.take('api-b', HELD)).toBe(false);
      // Still the first's: it retakes, the second is refused again.
      expect(await lease.take('api-a', HELD)).toBe(true);
      expect(await lease.take('api-b', HELD)).toBe(false);
    });

    it('the same holder retakes its own lease, which extends it', async () => {
      const lease = await h.fresh();
      expect(await lease.take('api-a', BRIEF)).toBe(true);
      expect(await lease.take('api-a', HELD)).toBe(true);
      await h.elapse(PAST_BRIEF);
      // The retake's ttl stands, not the first take's.
      expect(await lease.take('api-b', HELD)).toBe(false);
    });

    it('an expired lease is taken by another, and then refused to the old holder', async () => {
      const lease = await h.fresh();
      expect(await lease.take('api-a', BRIEF)).toBe(true);
      await h.elapse(PAST_BRIEF);
      expect(await lease.take('api-b', HELD)).toBe(true);
      expect(await lease.take('api-a', HELD)).toBe(false);
    });

    it('release frees it for another holder', async () => {
      const lease = await h.fresh();
      expect(await lease.take('api-a', HELD)).toBe(true);
      await lease.release('api-a');
      expect(await lease.take('api-b', HELD)).toBe(true);
    });

    it('release by a non-holder does not free it', async () => {
      const lease = await h.fresh();
      expect(await lease.take('api-a', HELD)).toBe(true);
      await lease.release('api-b');
      expect(await lease.take('api-b', HELD)).toBe(false);
      expect(await lease.take('api-a', HELD)).toBe(true);
    });

    it('release of a lease never taken is a no-op', async () => {
      const lease = await h.fresh();
      await expect(lease.release('api-a')).resolves.toBeUndefined();
      expect(await lease.take('api-a', HELD)).toBe(true);
    });
  });
}
