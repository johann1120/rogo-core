// The IActionHistory port CONTRACT (_plans/dispatcher-keeps-work-moving.md 2.1): an act is claimed
// under a unique key before it is sent and settled once; a claim never settled keeps its key; an
// unclaimed entry never collides; what happened next marks the latest unnoted entry; a change
// request's entries come newest first. Run against the fake in `pnpm check`
// (ActionHistory.fake.spec.ts) and against Prisma on the e2e database
// (test/e2e/dispatch/action-history.contract.e2e.spec.ts).
//
// Every id here is a fresh uuid (customer, change request, claim key), so the Prisma run shares the
// e2e database with the stack and touches nothing of it.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ActionClaimedError,
  type ClaimWrite,
  type HistoryWrite,
  type IActionHistory,
} from '../../src/dispatch/core/ports/ActionHistory.port.js';

export interface ActionHistoryContractHarness {
  port: IActionHistory;
  // A customer of its own for one case (the rows are keyed on it, for teardown).
  customer(): string;
  teardown?(): Promise<void>;
}

// Two writes a few milliseconds apart, so "newest first" has an order to keep.
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

function entry(customerId: string, changeRequestId: string, over: Partial<HistoryWrite> = {}) {
  return {
    customerId,
    changeRequestId,
    service: 'next_to_run',
    mode: 'act',
    action: 'release',
    reason: 'waiting at its stop point',
    by: 'system:dispatcher',
    ...over,
  } satisfies HistoryWrite;
}

function claimOf(
  customerId: string,
  changeRequestId: string,
  over: Partial<ClaimWrite> = {},
): ClaimWrite {
  return { ...entry(customerId, changeRequestId), claimKey: `release:${randomUUID()}:0`, ...over };
}

export function describeActionHistoryContract(
  name: string,
  factory: () => Promise<ActionHistoryContractHarness>,
): void {
  describe(`IActionHistory contract — ${name}`, () => {
    let h: ActionHistoryContractHarness;

    beforeAll(async () => {
      h = await factory();
    });
    afterAll(async () => {
      await h.teardown?.();
    });

    it('claims an act pending under its key, then settles it with what came of it', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const claimed = await h.port.claim(
        claimOf(customerId, cr, {
          claimKey: `release:${cr}:run-1:0`,
          stepKey: 'cr:cr:3',
          fingerprint: 'fp-1',
          detail: { hold: 'stop_point', asked: ['act'] },
        }),
      );
      expect(claimed).toMatchObject({
        customerId,
        changeRequestId: cr,
        service: 'next_to_run',
        mode: 'act',
        action: 'release',
        outcome: 'pending',
        claimKey: `release:${cr}:run-1:0`,
        stepKey: 'cr:cr:3',
        fingerprint: 'fp-1',
        detail: { hold: 'stop_point', asked: ['act'] },
        by: 'system:dispatcher',
        next: null,
      });
      expect(claimed.at).toBeInstanceOf(Date);

      expect(await h.port.settle(claimed.id, 'done', 'released')).toBe(true);
      const [read] = await h.port.of(cr);
      expect(read).toMatchObject({ id: claimed.id, outcome: 'done', reason: 'released' });
    });

    it('refuses a second claim of the same key with ActionClaimedError', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const key = `redo:${cr}:run-1:0`;
      await h.port.claim(claimOf(customerId, cr, { claimKey: key, action: 'redo' }));
      const second = h.port.claim(claimOf(customerId, cr, { claimKey: key, action: 'redo' }));
      await expect(second).rejects.toBeInstanceOf(ActionClaimedError);
      await expect(second).rejects.toMatchObject({ claimKey: key });
      expect(await h.port.of(cr)).toHaveLength(1);
    });

    it('lets exactly one of two concurrent claims of one key in', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const key = `resume:${cr}:park-1:0`;
      const results = await Promise.allSettled([
        h.port.claim(claimOf(customerId, cr, { claimKey: key, action: 'resume' })),
        h.port.claim(claimOf(customerId, cr, { claimKey: key, action: 'resume' })),
      ]);
      const won = results.filter((r) => r.status === 'fulfilled');
      const lost = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(won).toHaveLength(1);
      expect(lost).toHaveLength(1);
      expect(lost[0]?.reason).toBeInstanceOf(ActionClaimedError);
      expect(await h.port.of(cr)).toHaveLength(1);
    });

    it('keeps a claim whose send never settled pending, with its key still taken', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const key = `retry_step:${cr}:cr:cr:3:0`;
      const crashed = await h.port.claim(
        claimOf(customerId, cr, { claimKey: key, service: 'unblock_cr', action: 'retry_step' }),
      );
      // The sender "crashed": nothing settles it. A later caller with the same input finds it.
      await expect(
        h.port.claim(
          claimOf(customerId, cr, { claimKey: key, service: 'unblock_cr', action: 'retry_step' }),
        ),
      ).rejects.toBeInstanceOf(ActionClaimedError);
      const [read] = await h.port.of(cr);
      expect(read).toMatchObject({ id: crashed.id, outcome: 'pending', claimKey: key });
    });

    it('settles once: a second settle answers false and changes nothing', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const claimed = await h.port.claim(claimOf(customerId, cr));
      expect(await h.port.settle(claimed.id, 'failed', 'the signal was refused')).toBe(true);
      expect(await h.port.settle(claimed.id, 'done', 'later')).toBe(false);
      const [read] = await h.port.of(cr);
      expect(read).toMatchObject({ outcome: 'failed', reason: 'the signal was refused' });
    });

    it('never settles an unclaimed entry, nor an id it does not hold', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const recorded = await h.port.record({
        ...entry(customerId, cr, { mode: 'read', action: 'wait' }),
        outcome: 'suggested',
      });
      expect(await h.port.settle(recorded.id, 'done', null)).toBe(false);
      expect(await h.port.settle(randomUUID(), 'done', null)).toBe(false);
      const [read] = await h.port.of(cr);
      expect(read).toMatchObject({ outcome: 'suggested' });
    });

    it('records unclaimed entries as given, any number of them, never colliding', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const write = {
        ...entry(customerId, cr, { service: 'unblock_cr', mode: 'read', action: 'escalate' }),
        outcome: 'none',
      } as const;
      const first = await h.port.record(write);
      const second = await h.port.record(write);
      expect(first.id).not.toBe(second.id);
      expect(first).toMatchObject({
        claimKey: null,
        outcome: 'none',
        mode: 'read',
        service: 'unblock_cr',
        stepKey: null,
        fingerprint: null,
        detail: {},
        next: null,
      });
      expect(await h.port.of(cr)).toHaveLength(2);
    });

    it('notes what happened next on the latest unnoted entry of that change request and service only', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const other = randomUUID();
      const older = await h.port.record({ ...entry(customerId, cr), outcome: 'done' });
      await tick();
      const latest = await h.port.record({ ...entry(customerId, cr), outcome: 'done' });
      await tick();
      const otherService = await h.port.record({
        ...entry(customerId, cr, { service: 'unblock_cr', action: 'retry_step' }),
        outcome: 'done',
      });
      const otherCr = await h.port.record({ ...entry(customerId, other), outcome: 'done' });

      await h.port.noteNext(cr, 'next_to_run', 'moved');
      const byId = new Map((await h.port.of(cr)).map((e) => [e.id, e.next]));
      expect(byId.get(latest.id)).toBe('moved');
      expect(byId.get(older.id)).toBeNull();
      expect(byId.get(otherService.id)).toBeNull();
      expect((await h.port.of(other)).find((e) => e.id === otherCr.id)?.next).toBeNull();

      // The latest already has one: the next note goes to the newest that has none.
      await h.port.noteNext(cr, 'next_to_run', 'same');
      const again = new Map((await h.port.of(cr)).map((e) => [e.id, e.next]));
      expect(again.get(latest.id)).toBe('moved');
      expect(again.get(older.id)).toBe('same');

      // Nothing unnoted is left: a further note changes nothing.
      await h.port.noteNext(cr, 'next_to_run', 'moved');
      const last = new Map((await h.port.of(cr)).map((e) => [e.id, e.next]));
      expect(last.get(older.id)).toBe('same');
      expect(last.get(latest.id)).toBe('moved');
    });

    it("reads a change request's entries newest first, at most the limit, its own only", async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      const ids: string[] = [];
      for (const action of ['start', 'wait', 'release']) {
        ids.push(
          (await h.port.record({ ...entry(customerId, cr, { action }), outcome: 'done' })).id,
        );
        await tick();
      }
      await h.port.record({ ...entry(customerId, randomUUID()), outcome: 'done' });

      expect((await h.port.of(cr)).map((e) => e.id)).toEqual(ids.toReversed());
      expect((await h.port.of(cr, { limit: 2 })).map((e) => e.action)).toEqual(['release', 'wait']);
      expect(await h.port.of(randomUUID())).toEqual([]);
    });

    it('lists, per change request, its latest unnoted act-mode done entry, newest first', async () => {
      const customerId = h.customer();
      const [crA, crB, crC, crD] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
      const done = (cr: string, over: Partial<HistoryWrite> = {}) =>
        h.port.record({ ...entry(customerId, cr, over), outcome: 'done' });

      // A: two unnoted acts — only the latest is listed.
      await done(crA, { action: 'start' });
      await tick();
      const latestA = await done(crA, { action: 'release' });
      await tick();
      // B: its one act noted — not listed.
      await done(crB);
      await h.port.noteNext(crB, 'next_to_run', 'moved');
      await tick();
      // C: a read-mode entry, a refused act and a pending claim — none of them a done act.
      await done(crC, { mode: 'read', action: 'wait' });
      await h.port.record({ ...entry(customerId, crC), outcome: 'refused' });
      await h.port.claim(claimOf(customerId, crC));
      await tick();
      // D: the newest — listed first.
      const latestD = await done(crD, { action: 'redo' });
      // Another service of this customer, and another customer of this service: excluded.
      await done(crD, { service: 'unblock_cr', action: 'retry_step' });
      await h.port.record({ ...entry(h.customer(), randomUUID()), outcome: 'done' });

      const listed = await h.port.unnoted(customerId, 'next_to_run');
      expect(listed.map((e) => e.id)).toEqual([latestD.id, latestA.id]);
      expect(listed.every((e) => e.service === 'next_to_run' && e.next === null)).toBe(true);

      // Once A's latest is noted, A's older unnoted act is its latest unnoted one.
      await h.port.noteNext(crA, 'next_to_run', 'same');
      const after = await h.port.unnoted(customerId, 'next_to_run');
      expect(after.map((e) => e.action)).toEqual(['redo', 'start']);
      expect(await h.port.unnoted(h.customer(), 'next_to_run')).toEqual([]);
    });
  });
}
