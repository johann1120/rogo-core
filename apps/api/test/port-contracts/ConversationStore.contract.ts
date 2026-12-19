// The conversation store CONTRACT (_plans/mvp-rework/02-base-conversation.md, A1): a row of any
// purpose kept as given, its subject's ref as JSON, the columns a purpose may not have (customer,
// opener, activity, agent, session key) kept null, one row per id, the last activity moved in place,
// a close only of an open one, the closed rows of some purposes closed before a time, and the open
// one a person keeps on a subject — found by its match, written only when none is open, two writes
// at once making one row. Run over the fake in `pnpm check`
// (ConversationStore.fake.spec.ts) and over Prisma on the e2e database
// (test/e2e/work-tracking/conversation-store.contract.e2e.spec.ts). Every row is under a fresh
// uuid and only those are read, so a shared database's other rows never count.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type {
  ConversationRecord,
  ConversationStore,
  NewConversationRecord,
  OpenConversationMatch,
} from '../../src/agent-execution/core/ports/ConversationStore.port.js';

export interface ConversationStoreContractHarness {
  store: ConversationStore;
  // Removes these conversations.
  reset(conversationIds: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

function aRecord(over: Partial<NewConversationRecord> = {}): NewConversationRecord {
  const id = over.id ?? randomUUID();
  return {
    id,
    purpose: 'cr_intake',
    type: 'intake',
    ref: { intakeId: id },
    customerId: randomUUID(),
    openedBy: 'ada@example.com',
    activityType: 'cr_intake',
    agentId: randomUUID(),
    sessionKey: `cr-intake:${id}`,
    ...over,
  };
}

export function describeConversationStoreContract(
  name: string,
  factory: () => Promise<ConversationStoreContractHarness>,
): void {
  describe(`ConversationStore contract — ${name}`, () => {
    let h: ConversationStoreContractHarness;
    let added: string[] = [];

    async function add(over: Partial<NewConversationRecord> = {}): Promise<ConversationRecord> {
      const row = await h.store.create(aRecord(over));
      added.push(row.id);
      return row;
    }

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset(added);
      added = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it('creates an open row with its purpose, and reads it back as kept', async () => {
      const input = aRecord({ ref: { intakeId: 'i-1', nested: { n: 1, list: [true] } } });
      const created = await h.store.create(input);
      added.push(created.id);
      expect(created).toMatchObject({ ...input, state: 'open', closedAt: null });
      expect(created.createdAt).toBeInstanceOf(Date);
      expect(created.lastActivityAt).toEqual(created.createdAt);
      expect(await h.store.get(created.id)).toEqual(created);
    });

    it('keeps a row with no customer, opener, activity, agent or session key', async () => {
      const bare = await add({
        purpose: 'headless_run',
        customerId: null,
        openedBy: null,
        activityType: null,
        agentId: null,
        sessionKey: null,
      });
      expect(await h.store.get(bare.id)).toMatchObject({
        purpose: 'headless_run',
        customerId: null,
        openedBy: null,
        activityType: null,
        agentId: null,
        sessionKey: null,
        state: 'open',
      });
    });

    it('refuses a second row under one id', async () => {
      const row = await add();
      await expect(h.store.create(aRecord({ id: row.id, sessionKey: null }))).rejects.toThrow();
      expect((await h.store.get(row.id))?.purpose).toBe('cr_intake');
    });

    it('answers null for a conversation that is not there', async () => {
      expect(await h.store.get(randomUUID())).toBeNull();
    });

    it('moves the last activity to the time it is given', async () => {
      const row = await add();
      const when = new Date('2026-10-19T09:30:00.000Z');
      await h.store.touch(row.id, when);
      const read = await h.store.get(row.id);
      expect(read?.lastActivityAt).toEqual(when);
      expect(read?.createdAt).toEqual(row.createdAt);
    });

    it('closes only an open one: a second close is false', async () => {
      const row = await add();
      const when = new Date('2026-10-19T10:00:00.000Z');
      expect(await h.store.close(row.id, when)).toBe(true);
      expect(await h.store.get(row.id)).toMatchObject({ state: 'closed', closedAt: when });
      expect(await h.store.close(row.id, new Date())).toBe(false);
      expect((await h.store.get(row.id))?.closedAt).toEqual(when);
      expect(await h.store.close(randomUUID(), new Date())).toBe(false);
    });

    // The workspace sweep's read (_plans/chats-read-code.md, 1.6). Purposes are fresh per case, so a
    // shared database's other rows never match.
    it('lists the closed rows of the given purposes closed before `since`, never an open one', async () => {
      const mine = `ws-${randomUUID().slice(0, 8)}`;
      const other = `ws-${randomUUID().slice(0, 8)}`;
      const since = new Date('2026-10-19T12:00:00.000Z');
      const before = new Date('2026-10-19T11:00:00.000Z');
      const after = new Date('2026-10-19T13:00:00.000Z');
      const closedBefore = await add({ purpose: mine, sessionKey: null });
      const closedAfter = await add({ purpose: mine, sessionKey: null });
      // Open: never listed.
      await add({ purpose: mine, sessionKey: null });
      const otherPurpose = await add({ purpose: other, sessionKey: null });
      await h.store.close(closedBefore.id, before);
      await h.store.close(closedAfter.id, after);
      await h.store.close(otherPurpose.id, before);

      expect(await h.store.closedSince([mine], since)).toEqual([closedBefore.id]);
      expect(
        (await h.store.closedSince([mine, other], since)).toSorted((a, b) => a.localeCompare(b)),
      ).toEqual([closedBefore.id, otherPurpose.id].toSorted((a, b) => a.localeCompare(b)));
      expect(
        (await h.store.closedSince([mine], new Date('2026-10-20T00:00:00.000Z'))).toSorted((a, b) =>
          a.localeCompare(b),
        ),
      ).toEqual([closedBefore.id, closedAfter.id].toSorted((a, b) => a.localeCompare(b)));
      expect(await h.store.closedSince([], since)).toEqual([]);
    });

    // The open one a person keeps on a subject (_plans/conversation-windows-and-detail-level.md
    // 4.2). The customer is fresh per case, so a shared database's other rows never match.
    describe('the open one a match names', () => {
      const CR = '00000000-0000-4000-8000-0000000000a1';
      let match: OpenConversationMatch;
      const mine = (over: Partial<NewConversationRecord> = {}): NewConversationRecord =>
        aRecord({
          purpose: match.purpose,
          type: 'change_request',
          ref: { changeRequestId: CR, extra: 1 },
          customerId: match.customerId,
          openedBy: match.openedBy,
          sessionKey: null,
          ...over,
        });

      beforeEach(() => {
        match = {
          purpose: 'cr_assist',
          customerId: randomUUID(),
          openedBy: 'ada@example.com',
          ref: { changeRequestId: CR },
        };
      });

      it('finds the open row of its purpose, customer, opener and ref fields; null for none', async () => {
        expect(await h.store.findOpen(match)).toBeNull();
        const row = await add(mine());
        await add(mine({ purpose: 'cr_intake' }));
        await add(mine({ openedBy: 'bob@example.com' }));
        await add(mine({ ref: { changeRequestId: randomUUID() } }));
        await add(mine({ customerId: randomUUID() }));
        expect(await h.store.findOpen(match)).toEqual(row);
        expect(await h.store.findOpen({ ...match, openedBy: 'eve@example.com' })).toBeNull();
      });

      it('lists every row a match names, open or closed, the one used last first, up to the limit', async () => {
        expect(await h.store.listOf(match, 10)).toEqual([]);
        const first = await add(mine());
        const second = await add(mine());
        const closed = await add(mine());
        await add(mine({ openedBy: 'bob@example.com' }));
        await add(mine({ ref: { changeRequestId: randomUUID() } }));
        await add(mine({ customerId: randomUUID() }));
        await h.store.close(closed.id, new Date());
        await h.store.touch(first.id, new Date(Date.now() + 60_000));
        const listed = await h.store.listOf(match, 10);
        expect(listed.map((row) => row.id)[0]).toBe(first.id);
        expect(listed.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
          [first.id, second.id, closed.id].toSorted((a, b) => a.localeCompare(b)),
        );
        expect(await h.store.listOf(match, 1)).toHaveLength(1);
        expect(await h.store.listOf({ ...match, ref: {} }, 10)).toHaveLength(4);
      });

      it('pages a match after a position, in the same order, with no row twice or missed', async () => {
        const rows = [];
        for (let index = 0; index < 5; index += 1) rows.push(await add(mine()));
        await add(mine({ openedBy: 'bob@example.com' }));
        const seen: string[] = [];
        let after: ConversationRecord | undefined;
        for (;;) {
          const page = await h.store.listOf(match, 2, after);
          if (page.length === 0) break;
          seen.push(...page.map((row) => row.id));
          after = page.at(-1);
        }
        const whole = (await h.store.listOf(match, 10)).map((row) => row.id);
        expect(seen).toEqual(whole);
        expect(seen.toSorted((a, b) => a.localeCompare(b))).toEqual(
          rows.map((row) => row.id).toSorted((a, b) => a.localeCompare(b)),
        );
      });

      it('names and pins a row, closed ones too, and reads both back', async () => {
        const row = await add(mine());
        expect(row).toMatchObject({ name: null, pinnedAt: null });
        await h.store.close(row.id, new Date());
        const at = new Date('2026-12-19T12:00:00.000Z');
        expect(await h.store.rename(row.id, 'Export plan')).toBe(true);
        expect(await h.store.pin(row.id, at)).toBe(true);
        expect(await h.store.get(row.id)).toMatchObject({ name: 'Export plan', pinnedAt: at });
        expect(await h.store.rename(row.id, null)).toBe(true);
        expect(await h.store.pin(row.id, null)).toBe(true);
        expect(await h.store.get(row.id)).toMatchObject({ name: null, pinnedAt: null });
        expect(await h.store.rename(randomUUID(), 'x')).toBe(false);
        expect(await h.store.pin(randomUUID(), at)).toBe(false);
      });

      it('filters by name or subject name before the limit, any case, wildcards as text', async () => {
        const named = await add(mine({ ref: { changeRequestId: CR, name: 'Cards' } }));
        await h.store.rename(named.id, 'Export Plan');
        const subject = await add(mine({ ref: { changeRequestId: CR, name: 'Export screen' } }));
        for (let index = 0; index < 3; index += 1)
          await h.store.touch((await add(mine())).id, new Date(Date.now() + 60_000 + index));
        const found = await h.store.listOf(match, 2, undefined, 'export');
        expect(found.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual(
          [named.id, subject.id].toSorted((a, b) => a.localeCompare(b)),
        );
        expect(await h.store.listOf(match, 10, undefined, 'exp%')).toEqual([]);
        expect(await h.store.listOf(match, 10, undefined, 'plan_')).toEqual([]);
      });

      it('selects the pinned rows of a match, the last pinned first, by the same filter', async () => {
        const first = await add(mine({ ref: { changeRequestId: CR, name: 'Cards' } }));
        const second = await add(mine({ ref: { changeRequestId: CR, name: 'Export' } }));
        await add(mine());
        const theirs = await add(mine({ openedBy: 'bob@example.com' }));
        await h.store.pin(first.id, new Date('2026-12-19T10:00:00.000Z'));
        await h.store.pin(second.id, new Date('2026-12-19T11:00:00.000Z'));
        await h.store.pin(theirs.id, new Date('2026-12-19T12:00:00.000Z'));
        expect((await h.store.pinnedOf(match, 10)).map((row) => row.id)).toEqual([
          second.id,
          first.id,
        ]);
        expect((await h.store.pinnedOf(match, 10, 'card')).map((row) => row.id)).toEqual([
          first.id,
        ]);
        expect(await h.store.pinnedOf(match, 1)).toHaveLength(1);
      });

      it('counts the open rows a match names, never a closed one', async () => {
        expect(await h.store.countOpen(match)).toBe(0);
        await add(mine());
        const closed = await add(mine());
        await add(mine({ openedBy: 'bob@example.com' }));
        await h.store.close(closed.id, new Date());
        expect(await h.store.countOpen(match)).toBe(1);
        expect(await h.store.countOpen({ ...match, ref: {} })).toBe(1);
      });

      it('never a closed one; of several open, the one used last', async () => {
        const older = await add(mine());
        const newer = await add(mine());
        await h.store.touch(older.id, new Date(Date.now() + 60_000));
        expect((await h.store.findOpen(match))?.id).toBe(older.id);
        await h.store.close(older.id, new Date());
        expect((await h.store.findOpen(match))?.id).toBe(newer.id);
        await h.store.close(newer.id, new Date());
        expect(await h.store.findOpen(match)).toBeNull();
      });

      it('writes the row when none is open; else hands back the open one and writes nothing', async () => {
        const first = await h.store.createUnlessOpen(mine(), match);
        added.push(first.record.id);
        expect(first).toMatchObject({ created: true, record: { state: 'open' } });
        const again = mine();
        const second = await h.store.createUnlessOpen(again, match);
        added.push(again.id);
        expect(second).toEqual({ record: first.record, created: false });
        expect(await h.store.get(again.id)).toBeNull();
        await h.store.close(first.record.id, new Date());
        const third = await h.store.createUnlessOpen(again, match);
        expect(third.created).toBe(true);
        expect(third.record.id).toBe(again.id);
      });

      it('two writes at once make one row', async () => {
        const a = mine();
        const b = mine();
        added.push(a.id, b.id);
        const [one, two] = await Promise.all([
          h.store.createUnlessOpen(a, match),
          h.store.createUnlessOpen(b, match),
        ]);
        expect([one.created, two.created].filter(Boolean)).toHaveLength(1);
        expect(two.record.id).toBe(one.record.id);
        const written = [await h.store.get(a.id), await h.store.get(b.id)].filter(
          (row) => row !== null,
        );
        expect(written).toHaveLength(1);
      });
    });
  });
}
