// The IDispatchStore port CONTRACT for what overlapping work waiting adds
// (_plans/functional-areas/functional-area-hierarchy.md, Phase 5, 5.2 and 5.4): permissions —
// live ones only, oldest first, a second grant for the pair replacing the first, a revoke only of
// a live one in its customer; merges seen — the first sighting stands; the Dispatcher's pauses —
// one live per change request, a resume ending it; the `pause` / `resume` actions; and the switch
// (settings-registry 6.1) — off by default, its change answered, a repeat or a reset of nothing
// answered null, every switch logged but a reset of nothing. Run
// against the fake in `pnpm check` (DispatchStore.fake.spec.ts) and against Prisma on the e2e
// database (test/e2e/dispatch/dispatch-store.contract.e2e.spec.ts).
//
// Every id here is a fresh uuid and the store keeps plain ids with no foreign key, so the Prisma
// run shares the e2e database with the stack and touches nothing of it.

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type {
  IDispatchStore,
  PermissionWrite,
} from '../../src/dispatch/core/ports/DispatchStore.port.js';

export interface DispatchStoreContractHarness {
  port: IDispatchStore;
  // A customer of its own for one case (the store's rows are keyed on it).
  customer(): string;
  teardown?(): Promise<void>;
}

function grant(customerId: string, over: Partial<PermissionWrite> = {}): PermissionWrite {
  return {
    customerId,
    repositoryId: randomUUID(),
    earlierChangeRequestId: randomUUID(),
    laterChangeRequestId: randomUUID(),
    declaredAtGrant: ['ledger', 'payments'],
    earlierDeclaredAtGrant: ['payments'],
    metAtGrant: ['payments'],
    grantedBy: 'auth0|ada',
    ...over,
  };
}

// A customer's actions as `<kind> <by>`, sorted: two written in one millisecond have no order.
async function kindsOf(port: IDispatchStore, customerId: string): Promise<string[]> {
  return (await port.actionsSince(customerId, new Date(0)))
    .map((a) => `${a.kind} ${a.by ?? ''}`)
    .toSorted((a, b) => a.localeCompare(b));
}

export function describeDispatchStoreContract(
  name: string,
  factory: () => Promise<DispatchStoreContractHarness>,
): void {
  describe(`IDispatchStore contract (permissions, merges seen, pauses) — ${name}`, () => {
    let h: DispatchStoreContractHarness;

    beforeAll(async () => {
      h = await factory();
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    describe('permissions', () => {
      it('keeps a grant whole and lists it live, oldest first, for its customer only', async () => {
        const customerId = h.customer();
        const first = await h.port.grantPermission(grant(customerId));
        const second = await h.port.grantPermission(grant(customerId));
        await h.port.grantPermission(grant(h.customer()));

        expect(first).toMatchObject({
          customerId,
          declaredAtGrant: ['ledger', 'payments'],
          // What the hold compares at every read: kept as granted.
          earlierDeclaredAtGrant: ['payments'],
          metAtGrant: ['payments'],
          grantedBy: 'auth0|ada',
          revokedBy: null,
          revokedAt: null,
        });
        expect(first.grantedAt).toBeInstanceOf(Date);
        const live = await h.port.permissionsOf(customerId);
        expect(live.map((p) => p.id)).toEqual([first.id, second.id]);
        expect(live[0]).toEqual(first);
      });

      it('replaces the live permission of the same pair; the other way round is another pair', async () => {
        const customerId = h.customer();
        const pair = { earlierChangeRequestId: randomUUID(), laterChangeRequestId: randomUUID() };
        const first = await h.port.grantPermission(grant(customerId, pair));
        const again = await h.port.grantPermission(
          grant(customerId, { ...pair, declaredAtGrant: ['refunds'], grantedBy: 'auth0|bo' }),
        );
        const reversed = await h.port.grantPermission(
          grant(customerId, {
            earlierChangeRequestId: pair.laterChangeRequestId,
            laterChangeRequestId: pair.earlierChangeRequestId,
          }),
        );

        expect(again.id).not.toBe(first.id);
        const live = await h.port.permissionsOf(customerId);
        expect(live.map((p) => p.id)).toEqual([again.id, reversed.id]);
        expect(live[0]).toMatchObject({ declaredAtGrant: ['refunds'], grantedBy: 'auth0|bo' });
        // The replaced one is no longer live: revoking it finds nothing.
        expect(await h.port.revokePermission(customerId, first.id, 'auth0|ada')).toBe(false);
      });

      it('revokes a live permission once, only in its customer', async () => {
        const customerId = h.customer();
        const kept = await h.port.grantPermission(grant(customerId));

        expect(await h.port.revokePermission(h.customer(), kept.id, 'auth0|ada')).toBe(false);
        expect(await h.port.revokePermission(customerId, randomUUID(), 'auth0|ada')).toBe(false);
        expect(await h.port.permissionsOf(customerId)).toHaveLength(1);

        expect(await h.port.revokePermission(customerId, kept.id, 'auth0|bo')).toBe(true);
        expect(await h.port.permissionsOf(customerId)).toEqual([]);
        expect(await h.port.revokePermission(customerId, kept.id, 'auth0|bo')).toBe(false);
      });

      it('grants the pair again after a revoke', async () => {
        const customerId = h.customer();
        const pair = { earlierChangeRequestId: randomUUID(), laterChangeRequestId: randomUUID() };
        const first = await h.port.grantPermission(grant(customerId, pair));
        await h.port.revokePermission(customerId, first.id, 'auth0|ada');
        const again = await h.port.grantPermission(grant(customerId, pair));

        expect((await h.port.permissionsOf(customerId)).map((p) => p.id)).toEqual([again.id]);
      });
    });

    describe('merges seen', () => {
      it('keeps the first sighting of a change request, for its customer only', async () => {
        const customerId = h.customer();
        const cr = randomUUID();
        const other = randomUUID();
        await h.port.recordMergeSeen({ changeRequestId: cr, customerId, sha: 'a'.repeat(40) });
        await h.port.recordMergeSeen({ changeRequestId: cr, customerId, sha: 'b'.repeat(40) });
        await h.port.recordMergeSeen({ changeRequestId: other, customerId, sha: 'c'.repeat(40) });
        await h.port.recordMergeSeen({
          changeRequestId: randomUUID(),
          customerId: h.customer(),
          sha: 'd'.repeat(40),
        });

        const seen = await h.port.mergesSeen(customerId);
        expect(seen.map((m) => [m.changeRequestId, m.sha])).toEqual([
          [cr, 'a'.repeat(40)],
          [other, 'c'.repeat(40)],
        ]);
        expect(seen[0]?.seenAt).toBeInstanceOf(Date);
      });
    });

    describe("the Dispatcher's pauses", () => {
      it('lists the live ones; a second pause keeps when it began and takes what it waits for', async () => {
        const customerId = h.customer();
        const cr = randomUUID();
        const blocker = randomUUID();
        const another = randomUUID();
        await h.port.recordDispatcherPause({
          changeRequestId: cr,
          customerId,
          waitsFor: [blocker],
        });
        const [paused] = await h.port.dispatcherPauses(customerId);
        await h.port.recordDispatcherPause({
          changeRequestId: cr,
          customerId,
          waitsFor: [blocker, another],
        });

        const pauses = await h.port.dispatcherPauses(customerId);
        expect(pauses).toEqual([
          {
            changeRequestId: cr,
            customerId,
            waitsFor: [blocker, another],
            pausedAt: paused?.pausedAt,
            resumedAt: null,
          },
        ]);
        expect(await h.port.dispatcherPauses(h.customer())).toEqual([]);
      });

      it('ends a pause on resume; a resume of none changes nothing; a later pause is new', async () => {
        const customerId = h.customer();
        const cr = randomUUID();
        const kept = randomUUID();
        await h.port.recordDispatcherPause({ changeRequestId: cr, customerId, waitsFor: ['x'] });
        await h.port.recordDispatcherPause({ changeRequestId: kept, customerId, waitsFor: ['y'] });

        await h.port.recordDispatcherResume(cr);
        await h.port.recordDispatcherResume(randomUUID());
        expect((await h.port.dispatcherPauses(customerId)).map((p) => p.changeRequestId)).toEqual([
          kept,
        ]);

        await h.port.recordDispatcherPause({ changeRequestId: cr, customerId, waitsFor: ['z'] });
        const pauses = await h.port.dispatcherPauses(customerId);
        expect(pauses.map((p) => [p.changeRequestId, p.waitsFor])).toEqual([
          [kept, ['y']],
          [cr, ['z']],
        ]);
      });
    });

    it('logs a pause and a resume as actions', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      for (const kind of ['pause', 'resume'] as const) {
        await h.port.recordAction({
          customerId,
          kind,
          changeRequestId: cr,
          workItemId: null,
          outcome: 'done',
          reason: null,
          by: 'system:dispatcher',
        });
      }
      const actions = await h.port.actionsSince(customerId, new Date(0));
      expect(actions.map((a) => a.kind).toSorted((a, b) => a.localeCompare(b))).toEqual([
        'pause',
        'resume',
      ]);
    });

    // The stop point's acts (_plans/mvp-rework/10-cr-orchestration.md): both kinds are kept, and
    // neither names a park.
    it('logs a release and a redo as actions, naming no park', async () => {
      const customerId = h.customer();
      const cr = randomUUID();
      for (const kind of ['release', 'redo'] as const) {
        const stored = await h.port.recordAction({
          customerId,
          kind,
          changeRequestId: cr,
          workItemId: null,
          outcome: kind === 'release' ? 'done' : 'refused',
          reason: kind === 'redo' ? 'redo:detailed_design:abc123 — refused' : null,
          by: 'system:dispatcher',
        });
        expect(stored).toMatchObject({ kind, parkEventId: null, stepKey: null });
      }
      const actions = await h.port.actionsSince(customerId, new Date(0));
      expect(
        actions.map((a) => `${a.kind}:${a.outcome}`).toSorted((a, b) => a.localeCompare(b)),
      ).toEqual(['redo:refused', 'release:done']);
    });

    // `resume_interrupted` is history only (the former rule 3, `unblock_cr`'s now): nothing
    // writes it, and no action written names a park.
    describe('no park on what is written', () => {
      it('names no park on an action it writes', async () => {
        const customerId = h.customer();
        const stored = await h.port.recordAction({
          customerId,
          kind: 'resume',
          changeRequestId: randomUUID(),
          workItemId: null,
          outcome: 'done',
          reason: null,
          by: 'system:dispatcher',
        });
        expect(stored).toMatchObject({ parkEventId: null, stepKey: null });
      });
    });

    // The switch (settings-registry 6.1): the customer's `dispatcher.acts` override,
    // written with its action.
    describe('the switch', () => {
      it('reads off for a customer never switched', async () => {
        expect(await h.port.acts(h.customer())).toBe(false);
      });

      it('answers the change, or null on a repeat — whose action is still written', async () => {
        const customerId = h.customer();
        const on = await h.port.setActs(customerId, true, 'auth0|ada');
        expect(on).toMatchObject({
          key: 'dispatcher.acts',
          scope: { level: 'customer', id: customerId },
          before: null,
          after: true,
          changedBy: 'auth0|ada',
        });
        expect(await h.port.acts(customerId)).toBe(true);
        expect(await h.port.setActs(customerId, true, 'auth0|bob')).toBeNull();
        const off = await h.port.setActs(customerId, false, 'auth0|cy');
        expect(off).toMatchObject({ before: true, after: false, changedBy: 'auth0|cy' });
        expect(await h.port.acts(customerId)).toBe(false);
        expect(await kindsOf(h.port, customerId)).toEqual([
          'switched_off auth0|cy',
          'switched_on auth0|ada',
          'switched_on auth0|bob',
        ]);
      });

      it('resets to off with a switched_off action; a reset of nothing writes nothing', async () => {
        const customerId = h.customer();
        expect(await h.port.setActs(customerId, null, 'auth0|ada')).toBeNull();
        expect(await kindsOf(h.port, customerId)).toEqual([]);

        await h.port.setActs(customerId, true, 'auth0|ada');
        const reset = await h.port.setActs(customerId, null, 'auth0|bob');
        expect(reset).toMatchObject({
          key: 'dispatcher.acts',
          scope: { level: 'customer', id: customerId },
          before: true,
          after: null,
          changedBy: 'auth0|bob',
        });
        expect(await h.port.acts(customerId)).toBe(false);
        expect(await kindsOf(h.port, customerId)).toEqual([
          'switched_off auth0|bob',
          'switched_on auth0|ada',
        ]);
        expect(await h.port.setActs(customerId, null, 'auth0|cy')).toBeNull();
        expect(await kindsOf(h.port, customerId)).toHaveLength(2);
      });
    });
  });
}
