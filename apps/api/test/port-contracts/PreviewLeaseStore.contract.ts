// The IPreviewLeaseStore port CONTRACT (_plans/rogo-preview-cap-and-build.md, 1.4): a lease is
// taken only below `max`, at the cap the CR waits and is told who holds the slots, re-acquiring
// a held lease is taken and starts a new attempt, a waiter is promoted once a slot frees, release
// is idempotent, and two acquirers racing for the last slot get exactly one. Run against the fake
// in `pnpm check` (PreviewLeaseStore.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/change-requests/preview-lease-store.contract.e2e.spec.ts).
//
// The e2e database is shared: it may already hold `held` leases (the migration's backfill,
// another run). Every case reads the held count first and sets `max` relative to it, and only
// ever reads back the CRs it made.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type {
  IPreviewLeaseStore,
  PreviewLease,
} from '../../src/change-requests/core/ports/PreviewLeaseStore.port.js';

export interface ContractCr {
  changeRequestId: string;
  repositoryId: string;
  workflowId: string;
  // How holders and waiters name it.
  repositoryName: string;
  number: number;
}

export interface PreviewLeaseStoreContractHarness {
  port: IPreviewLeaseStore;
  // A CR no other case or run uses (a real row where the store needs one).
  cr(): Promise<ContractCr>;
  // Waits out `ms` of the clock the store stamps with.
  elapse(ms: number): Promise<void>;
  teardown?(): Promise<void>;
}

// Long enough that a real database's timestamps differ between two calls.
const TICK = 25;

// A CR as holders name it.
const named = (c: ContractCr) => ({
  changeRequestId: c.changeRequestId,
  repositoryName: c.repositoryName,
  number: c.number,
});
const sorted = (ids: string[]): string[] => ids.toSorted((a, b) => a.localeCompare(b));

export function describePreviewLeaseStoreContract(
  name: string,
  factory: () => Promise<PreviewLeaseStoreContractHarness>,
): void {
  describe(`IPreviewLeaseStore contract — ${name}`, () => {
    let h: PreviewLeaseStoreContractHarness;
    const made: string[] = [];

    beforeAll(async () => {
      h = await factory();
    });
    afterEach(async () => {
      for (const id of made.splice(0)) await h.port.release(id);
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    const cr = async (): Promise<ContractCr> => {
      const c = await h.cr();
      made.push(c.changeRequestId);
      return c;
    };
    const acquire = (c: ContractCr, max: number) =>
      h.port.tryAcquire({
        changeRequestId: c.changeRequestId,
        repositoryId: c.repositoryId,
        workflowId: c.workflowId,
        max,
      });
    // Held leases that are not this contract's — the shared database's baseline.
    const baseline = async (): Promise<number> => (await h.port.holders()).length;
    const ours = (leases: PreviewLease[]): string[] =>
      leases.map((l) => l.changeRequestId).filter((id) => made.includes(id));

    it('reports the held leases already in the store — the baseline every max is set from', async ({
      annotate,
    }) => {
      const base = await baseline();
      expect(base).toBeGreaterThanOrEqual(0);
      await annotate(`baseline: ${String(base)} held lease(s) before the contract`);
    });

    it('below max takes the lease and stamps it', async () => {
      const base = await baseline();
      const a = await cr();
      expect(await acquire(a, base + 1)).toEqual({ taken: true, previous: null });
      const lease = await h.port.find(a.changeRequestId);
      expect(lease).toMatchObject({
        ...named(a),
        repositoryId: a.repositoryId,
        workflowId: a.workflowId,
        state: 'held',
      });
      expect(lease?.acquiredAt).toBeInstanceOf(Date);
      expect(lease?.attemptStartedAt).toBeInstanceOf(Date);
      expect(lease?.requestedAt).toBeInstanceOf(Date);
    });

    it('at max the CR waits, is told who holds the slots, and keeps its place', async () => {
      const base = await baseline();
      const a = await cr();
      const b = await cr();
      expect(await acquire(a, base + 1)).toEqual({ taken: true, previous: null });

      const first = await acquire(b, base + 1);
      expect(first.taken).toBe(false);
      expect(first.previous).toBeNull();
      if (first.taken) throw new Error('unreachable');
      expect(first.holders).toContainEqual(named(a));
      expect(first.holders.map((x) => x.changeRequestId)).not.toContain(b.changeRequestId);

      const waiting = await h.port.find(b.changeRequestId);
      expect(waiting).toMatchObject({ ...named(b), state: 'waiting', workflowId: b.workflowId });
      expect(waiting?.acquiredAt).toBeNull();
      expect(waiting?.attemptStartedAt).toBeNull();

      await h.elapse(TICK);
      const again = await acquire(b, base + 1);
      expect(again).toMatchObject({ taken: false, previous: 'waiting' });
      expect((await h.port.find(b.changeRequestId))?.requestedAt).toEqual(waiting?.requestedAt);
      expect(ours(await h.port.waiters())).toEqual([b.changeRequestId]);
      expect(ours(await h.port.holders())).toEqual([a.changeRequestId]);
    });

    it('re-acquiring a held lease is taken, even over a lowered max, and starts a new attempt', async () => {
      const base = await baseline();
      const a = await cr();
      await acquire(a, base + 1);
      const before = await h.port.find(a.changeRequestId);
      await h.elapse(TICK);
      // `max` now one below the held count (a lowered setting): the holder is never evicted.
      expect(await acquire(a, base)).toEqual({
        taken: true,
        previous: 'held',
      });
      const after = await h.port.find(a.changeRequestId);
      expect(after?.state).toBe('held');
      expect(after?.acquiredAt).toEqual(before?.acquiredAt);
      expect(after?.requestedAt).toEqual(before?.requestedAt);
      expect(after?.attemptStartedAt?.getTime()).toBeGreaterThan(
        before?.attemptStartedAt?.getTime() ?? Number.POSITIVE_INFINITY,
      );
    });

    it('release removes the lease whatever its state, and twice is a no-op', async () => {
      const base = await baseline();
      const a = await cr();
      const b = await cr();
      await acquire(a, base + 1);
      await acquire(b, base + 1);
      expect((await h.port.find(b.changeRequestId))?.state).toBe('waiting');

      expect(await h.port.release(a.changeRequestId)).toBe(true);
      expect(await h.port.release(a.changeRequestId)).toBe(false);
      expect(await h.port.find(a.changeRequestId)).toBeNull();

      expect(await h.port.release(b.changeRequestId)).toBe(true);
      expect(await h.port.release(b.changeRequestId)).toBe(false);
      expect(await h.port.find(b.changeRequestId)).toBeNull();
      expect(ours(await h.port.holders())).toEqual([]);
      expect(ours(await h.port.waiters())).toEqual([]);
    });

    it('a waiter is promoted to held once a slot frees, keeping when it asked', async () => {
      const base = await baseline();
      const a = await cr();
      const b = await cr();
      await acquire(a, base + 1);
      await acquire(b, base + 1);
      const waiting = await h.port.find(b.changeRequestId);

      await h.port.release(a.changeRequestId);
      await h.elapse(TICK);
      expect(await acquire(b, base + 1)).toEqual({ taken: true, previous: 'waiting' });
      const held = await h.port.find(b.changeRequestId);
      expect(held?.state).toBe('held');
      expect(held?.requestedAt).toEqual(waiting?.requestedAt);
      expect(held?.acquiredAt?.getTime()).toBeGreaterThan(waiting?.requestedAt.getTime() ?? 0);
      expect(held?.attemptStartedAt).toEqual(held?.acquiredAt);
      expect(ours(await h.port.waiters())).toEqual([]);
    });

    it('a raised max lets a waiter through on its next try', async () => {
      const base = await baseline();
      const a = await cr();
      const b = await cr();
      await acquire(a, base + 1);
      expect((await acquire(b, base + 1)).taken).toBe(false);
      expect(await acquire(b, base + 2)).toEqual({ taken: true, previous: 'waiting' });
      expect(sorted(ours(await h.port.holders()))).toEqual(
        sorted([a.changeRequestId, b.changeRequestId]),
      );
    });

    it('two acquirers racing for the last slot: exactly one takes it', async () => {
      const base = await baseline();
      const a = await cr();
      const b = await cr();
      const c = await cr();
      const max = base + 2;
      await acquire(a, max); // now at max − 1
      const [rb, rc] = await Promise.all([acquire(b, max), acquire(c, max)]);
      expect([rb.taken, rc.taken].filter(Boolean)).toHaveLength(1);
      expect(rb.previous).toBeNull();
      expect(rc.previous).toBeNull();
      const loser = rb.taken ? c : b;
      const winner = rb.taken ? b : c;
      expect((await h.port.find(loser.changeRequestId))?.state).toBe('waiting');
      expect(sorted(ours(await h.port.holders()))).toEqual(
        sorted([a.changeRequestId, winner.changeRequestId]),
      );
      const lost = rb.taken ? rc : rb;
      if (lost.taken) throw new Error('unreachable');
      expect(lost.holders).toEqual(expect.arrayContaining([named(a), named(winner)]));
    });

    it('holders and waiters are named and listed oldest first', async () => {
      const base = await baseline();
      const [a, b, c, d] = [await cr(), await cr(), await cr(), await cr()];
      await acquire(a, base + 2);
      await h.elapse(TICK);
      await acquire(b, base + 2);
      await h.elapse(TICK);
      await acquire(c, base + 2);
      await h.elapse(TICK);
      await acquire(d, base + 2);

      const holders = (await h.port.holders()).filter((l) => made.includes(l.changeRequestId));
      expect(holders.map((l) => l.changeRequestId)).toEqual([a.changeRequestId, b.changeRequestId]);
      expect(holders[0]).toMatchObject({ ...named(a), workflowId: a.workflowId, state: 'held' });
      expect(holders[1]).toMatchObject({ ...named(b), workflowId: b.workflowId, state: 'held' });

      const waiters = (await h.port.waiters()).filter((l) => made.includes(l.changeRequestId));
      expect(waiters.map((l) => l.changeRequestId)).toEqual([c.changeRequestId, d.changeRequestId]);
      expect(waiters[0]).toMatchObject({ ...named(c), workflowId: c.workflowId, state: 'waiting' });
      expect(waiters[1]).toMatchObject({ ...named(d), workflowId: d.workflowId, state: 'waiting' });
    });

    it('a CR with no lease reads as none', async () => {
      const a = await cr();
      expect(await h.port.find(a.changeRequestId)).toBeNull();
      expect(await h.port.release(a.changeRequestId)).toBe(false);
    });
  });
}
