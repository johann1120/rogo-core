// The target chat store CONTRACT (_plans/target-chat-and-attachments.md, 3.1, 3.2, 3.8): a
// conversation kept as given (its ref and descriptor as JSON), its descriptor, session flag and
// activity changed in place, a close only of an open one, the open ones read oldest activity first
// and the idle ones before a time, proposals in the order they were made with their decisions, one
// decision per proposal and field (the same again `same`, a different one `conflict`), and one
// lease. The conversations table is shared with other purposes (_plans/mvp-rework/
// 02-base-conversation.md, A1): a row of another purpose is never read, listed or changed. Run over the fake in `pnpm check` (TargetChatStore.fake.spec.ts) and over Prisma on the e2e
// database (test/e2e/work-tracking/conversation-store.contract.e2e.spec.ts). Every row is under a fresh uuid and
// only those are read, so a shared database's other rows never count.

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type {
  NewConversation,
  NewProposal,
  StoredConversation,
  StoredDecision,
  TargetChatStore,
} from '../../src/work-tracking/core/target-chat/ports/TargetChatStore.port.js';

export interface TargetChatStoreContractHarness {
  store: TargetChatStore;
  // Removes these conversations, with their proposals and decisions.
  reset(conversationIds: string[]): Promise<void>;
  // Puts an open row of another purpose into the shared conversations table (A1), its last
  // activity at `lastActivityAt`.
  seedOtherPurpose(id: string, lastActivityAt: Date): Promise<void>;
  // That row as the table holds it.
  otherPurposeRow(
    id: string,
  ): Promise<{ state: string; sessionOpen: boolean; lastActivityAt: Date } | null>;
  teardown?(): Promise<void>;
}

const DESCRIPTOR = {
  version: 2,
  purpose: 'File a bug.',
  fields: [{ key: 'title', label: 'Title', kind: 'text' }],
};

// Long before any row a running stack writes, so the ones a spec touches sort first.
const LONG_AGO = new Date('2001-01-01T00:00:00.000Z');
const at = (minutes: number): Date => new Date(LONG_AGO.getTime() + minutes * 60_000);

function aConversation(over: Partial<NewConversation> = {}): NewConversation {
  const id = over.id ?? randomUUID();
  return {
    id,
    type: 'form',
    ref: { customerId: randomUUID(), formId: 'new-bug' },
    customerId: randomUUID(),
    openedBy: 'ada@example.com',
    activityType: 'target_chat',
    agentId: randomUUID(),
    descriptor: null,
    descriptorVersion: null,
    sessionKey: `target-chat:${id}`,
    ...over,
  };
}

function aProposal(conversationId: string, over: Partial<NewProposal> = {}): NewProposal {
  return {
    id: randomUUID(),
    conversationId,
    changes: { title: 'Login fails on Safari', labels: ['auth', 'safari'] },
    rationale: 'The screenshot shows the Safari error.',
    descriptorVersion: 2,
    seen: { title: null, labels: [] },
    ...over,
  };
}

function aDecision(proposalId: string, over: Partial<StoredDecision> = {}): StoredDecision {
  return {
    proposalId,
    field: 'title',
    outcome: 'accepted',
    value: null,
    decidedBy: 'ada@example.com',
    decidedAt: new Date('2026-10-07T12:00:00.000Z'),
    ...over,
  };
}

export function describeTargetChatStoreContract(
  name: string,
  factory: () => Promise<TargetChatStoreContractHarness>,
): void {
  describe(`TargetChatStore contract — ${name}`, () => {
    let h: TargetChatStoreContractHarness;
    let added: string[] = [];

    async function add(over: Partial<NewConversation> = {}): Promise<StoredConversation> {
      const row = await h.store.create(aConversation(over));
      added.push(row.id);
      return row;
    }

    const mine = (rows: StoredConversation[]): string[] =>
      rows.map((row) => row.id).filter((id) => added.includes(id));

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

    it('creates an open conversation with no session, and reads it back as kept', async () => {
      const input = aConversation({
        ref: { customerId: randomUUID(), formId: 'pane:draft-1', nested: { n: 1, list: [true] } },
      });
      const created = await h.store.create(input);
      added.push(created.id);
      expect(created).toMatchObject({
        ...input,
        state: 'open',
        sessionOpen: false,
        closedAt: null,
      });
      expect(created.createdAt).toBeInstanceOf(Date);
      expect(created.lastActivityAt).toEqual(created.createdAt);
      expect(await h.store.get(created.id)).toEqual(created);
    });

    it('keeps a descriptor as an object, and none as null', async () => {
      const described = await add({ descriptor: DESCRIPTOR, descriptorVersion: 2 });
      expect((await h.store.get(described.id))?.descriptor).toEqual(DESCRIPTOR);
      expect((await h.store.get(described.id))?.descriptorVersion).toBe(2);
      const bare = await add();
      expect((await h.store.get(bare.id))?.descriptor).toBeNull();
      expect((await h.store.get(bare.id))?.descriptorVersion).toBeNull();
    });

    it('answers null for a conversation that is not there', async () => {
      expect(await h.store.get(randomUUID())).toBeNull();
    });

    it('replaces the descriptor and its version', async () => {
      const row = await add();
      const next = { ...DESCRIPTOR, version: 3 };
      await h.store.setDescriptor(row.id, next, 3);
      expect(await h.store.get(row.id)).toMatchObject({ descriptor: next, descriptorVersion: 3 });
      await h.store.setDescriptor(row.id, null, null);
      expect(await h.store.get(row.id)).toMatchObject({
        descriptor: null,
        descriptorVersion: null,
      });
    });

    it('sets and clears the session flag', async () => {
      const row = await add();
      await h.store.setSessionOpen(row.id, true);
      expect((await h.store.get(row.id))?.sessionOpen).toBe(true);
      await h.store.setSessionOpen(row.id, false);
      expect((await h.store.get(row.id))?.sessionOpen).toBe(false);
    });

    it('moves the last activity to the time it is given', async () => {
      const row = await add();
      const when = new Date('2026-10-07T09:30:00.000Z');
      await h.store.touch(row.id, when);
      const read = await h.store.get(row.id);
      expect(read?.lastActivityAt).toEqual(when);
      expect(read?.createdAt).toEqual(row.createdAt);
    });

    it('closes only an open one: the session flag drops, a second close is false', async () => {
      const row = await add();
      await h.store.setSessionOpen(row.id, true);
      const when = new Date('2026-10-07T10:00:00.000Z');
      expect(await h.store.close(row.id, when)).toBe(true);
      expect(await h.store.get(row.id)).toMatchObject({
        state: 'closed',
        sessionOpen: false,
        closedAt: when,
      });
      expect(await h.store.close(row.id, new Date())).toBe(false);
      expect((await h.store.get(row.id))?.closedAt).toEqual(when);
      expect(await h.store.close(randomUUID(), new Date())).toBe(false);
    });

    it('lists the open ones, the oldest activity first, never a closed one', async () => {
      const a = await add();
      const b = await add();
      const c = await add();
      const closed = await add();
      await h.store.touch(a.id, at(3));
      await h.store.touch(b.id, at(1));
      await h.store.touch(c.id, at(2));
      await h.store.touch(closed.id, at(0));
      await h.store.close(closed.id, new Date());
      expect(mine(await h.store.listOpen(10_000))).toEqual([b.id, c.id, a.id]);
      // The limit takes the oldest.
      const two = await h.store.listOpen(2);
      expect(two).toHaveLength(2);
      expect(two[0]?.id).toBe(b.id);
    });

    it('answers the open ones idle since before a time', async () => {
      const idle = await add();
      const busy = await add();
      const closed = await add();
      await h.store.touch(idle.id, at(0));
      await h.store.touch(busy.id, at(60));
      await h.store.touch(closed.id, at(0));
      await h.store.close(closed.id, new Date());
      const due = await h.store.idleBefore(at(30), 10_000);
      expect(due).toContain(idle.id);
      expect(due).not.toContain(busy.id);
      expect(due).not.toContain(closed.id);
      // Strictly before: a row whose activity is the time itself is not idle.
      expect(await h.store.idleBefore(at(0), 10_000)).not.toContain(idle.id);
    });

    it('adds a proposal as given, with no decisions', async () => {
      const row = await add();
      const input = aProposal(row.id);
      const stored = await h.store.addProposal(input);
      expect(stored).toMatchObject({ ...input, decisions: [] });
      expect(stored.createdAt).toBeInstanceOf(Date);
      expect(await h.store.proposal(stored.id)).toEqual(stored);
      expect(await h.store.proposal(randomUUID())).toBeNull();
      const unversioned = await h.store.addProposal(aProposal(row.id, { descriptorVersion: null }));
      expect((await h.store.proposal(unversioned.id))?.descriptorVersion).toBeNull();
    });

    it('lists a conversation’s proposals in the order they were made, each with its decisions', async () => {
      const row = await add();
      const other = await add();
      const first = await h.store.addProposal(aProposal(row.id));
      const second = await h.store.addProposal(aProposal(row.id, { changes: { title: 'Two' } }));
      const third = await h.store.addProposal(aProposal(row.id, { changes: { title: 'Three' } }));
      await h.store.addProposal(aProposal(other.id));
      await h.store.decide(aDecision(first.id, { decidedAt: new Date('2026-10-07T12:00:00Z') }));
      await h.store.decide(
        aDecision(first.id, {
          field: 'labels',
          outcome: 'dismissed',
          decidedAt: new Date('2026-10-07T12:01:00Z'),
        }),
      );
      const listed = await h.store.proposals(row.id);
      expect(listed.map((p) => p.id)).toEqual([first.id, second.id, third.id]);
      expect(listed[0]?.decisions).toEqual([
        aDecision(first.id, { decidedAt: new Date('2026-10-07T12:00:00Z') }),
        aDecision(first.id, {
          field: 'labels',
          outcome: 'dismissed',
          decidedAt: new Date('2026-10-07T12:01:00Z'),
        }),
      ]);
      expect(listed[1]?.decisions).toEqual([]);
      expect(await h.store.proposals(randomUUID())).toEqual([]);
    });

    it('writes one decision per proposal and field: the same again is same, another conflict', async () => {
      const row = await add();
      const proposal = await h.store.addProposal(aProposal(row.id));
      const edited = { text: 'Login fails on Safari 18', n: 1 };
      expect(await h.store.decide(aDecision(proposal.id, { value: edited }))).toBe('written');
      expect(await h.store.decide(aDecision(proposal.id, { decidedBy: 'bob@example.com' }))).toBe(
        'same',
      );
      expect(await h.store.decide(aDecision(proposal.id, { outcome: 'dismissed' }))).toBe(
        'conflict',
      );
      // The first decision holds: nothing the later calls said was written.
      const held = await h.store.proposal(proposal.id);
      expect(held?.decisions).toEqual([aDecision(proposal.id, { value: edited })]);
      // Another field is its own decision.
      expect(
        await h.store.decide(aDecision(proposal.id, { field: 'labels', outcome: 'dismissed' })),
      ).toBe('written');
      expect((await h.store.proposal(proposal.id))?.decisions).toHaveLength(2);
    });

    it('never reads, lists, sweeps or changes a row of another purpose (the table is shared)', async () => {
      const foreign = randomUUID();
      added.push(foreign);
      await h.seedOtherPurpose(foreign, at(0));
      const mineToo = await add();
      await h.store.touch(mineToo.id, at(0));
      expect(await h.store.get(foreign)).toBeNull();
      const open = (await h.store.listOpen(10_000)).map((row) => row.id);
      expect(open).toContain(mineToo.id);
      expect(open).not.toContain(foreign);
      const idle = await h.store.idleBefore(at(30), 10_000);
      expect(idle).toContain(mineToo.id);
      expect(idle).not.toContain(foreign);
      expect(await h.store.close(foreign, new Date())).toBe(false);
      await h.store.setSessionOpen(foreign, true);
      await h.store.touch(foreign, at(90));
      // Nothing above changed it.
      expect(await h.otherPurposeRow(foreign)).toEqual({
        state: 'open',
        sessionOpen: false,
        lastActivityAt: at(0),
      });
      expect(await h.store.get(foreign)).toBeNull();
    });

    it('lets one holder take the lease until it is released or expires', async () => {
      const a = `holder-${randomUUID()}`;
      const b = `holder-${randomUUID()}`;
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      expect(await h.store.takeLease(b, 60_000)).toBe(false);
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      // Another holder's release frees nothing.
      await h.store.releaseLease(b);
      expect(await h.store.takeLease(b, 60_000)).toBe(false);
      await h.store.releaseLease(a);
      expect(await h.store.takeLease(b, 1)).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await h.store.takeLease(a, 60_000)).toBe(true);
      await h.store.releaseLease(a);
    });
  });
}
