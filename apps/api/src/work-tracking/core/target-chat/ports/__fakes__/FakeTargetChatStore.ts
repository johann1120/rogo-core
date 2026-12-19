// Target chats in memory, kept to what Postgres keeps: one decision per proposal and field, a
// close only of an open conversation, and one lease. The conversations table is shared with other
// purposes (agent_execution.conversations): a row put in with `addOtherPurpose` sits beside target
// chat's and is never read, listed or changed here, as the Prisma store filters on `purpose`.

import {
  type ConversationRecord,
  type ConversationStore,
  isMatch,
  isOpenMatch,
  lastActiveFirst,
  matchesQuery,
  type NewConversationRecord,
  type OpenConversationMatch,
  pinnedLastFirst,
} from '../../../../../agent-execution/core/ports/ConversationStore.port.js';
import type {
  NewConversation,
  NewProposal,
  StoredConversation,
  StoredDecision,
  StoredProposal,
  TargetChatStore,
} from '../TargetChatStore.port.js';

const clone = <T>(value: T): T => structuredClone(value);

// The PURPOSE column a row of target chat's has in the shared table.
const TARGET_CHAT = 'target_chat';

export class FakeTargetChatStore implements TargetChatStore {
  readonly conversations = new Map<string, StoredConversation>();
  readonly proposalRows = new Map<string, Omit<StoredProposal, 'decisions'>>();
  readonly decisions: StoredDecision[] = [];
  // Rows of another purpose in the shared table, by id.
  readonly otherPurposes = new Map<string, string>();
  private readonly labels = new Map<string, { name: string | null; pinnedAt: Date | null }>();
  private tick = 0;
  private lease: { holder: string; until: number } | null = null;

  // Strictly increasing, so two rows made in one millisecond still sort.
  private now(): Date {
    this.tick += 1;
    return new Date(Date.now() + this.tick);
  }

  create(conversation: NewConversation): Promise<StoredConversation> {
    const at = this.now();
    const row: StoredConversation = {
      ...clone(conversation),
      state: 'open',
      sessionOpen: false,
      createdAt: at,
      lastActivityAt: at,
      closedAt: null,
    };
    this.conversations.set(row.id, row);
    return Promise.resolve(clone(row));
  }

  // The same rows as the base conversation's store reads them (_plans/mvp-rework/02-base-conversation.md,
  // A4): in Postgres both stores read `agent_execution.conversations`, so a spec that wires the base
  // over this fake hands it this view, never a second copy.
  asConversationStore(): ConversationStore {
    const recordOf = (row: StoredConversation): ConversationRecord => ({
      id: row.id,
      purpose: this.otherPurposes.get(row.id) ?? TARGET_CHAT,
      type: row.type,
      ref: clone(row.ref),
      customerId: row.customerId,
      openedBy: row.openedBy,
      activityType: row.activityType,
      agentId: row.agentId,
      sessionKey: row.sessionKey,
      state: row.state,
      createdAt: row.createdAt,
      lastActivityAt: row.lastActivityAt,
      closedAt: row.closedAt,
      name: this.labels.get(row.id)?.name ?? null,
      pinnedAt: this.labels.get(row.id)?.pinnedAt ?? null,
    });
    const label = (id: string, change: { name?: string | null; pinnedAt?: Date | null }) => {
      if (!this.conversations.has(id)) return Promise.resolve(false);
      const was = this.labels.get(id) ?? { name: null, pinnedAt: null };
      this.labels.set(id, { ...was, ...change });
      return Promise.resolve(true);
    };
    // Another purpose's row (an intake's, a run conversation's) written through the base; target
    // chat writes its own through its own store.
    const create = (record: NewConversationRecord): Promise<ConversationRecord> => {
      if (record.purpose === TARGET_CHAT) {
        return Promise.reject(new Error('target chat creates its rows through its own store'));
      }
      if (this.conversations.has(record.id)) {
        return Promise.reject(new Error(`a conversation ${record.id} already exists`));
      }
      const at = this.now();
      const row: StoredConversation = {
        id: record.id,
        type: record.type,
        ref: clone(record.ref),
        // The shared table's columns, nullable for another purpose; kept as the base wrote them.
        customerId: record.customerId as unknown as string,
        openedBy: record.openedBy as unknown as string,
        activityType: record.activityType as unknown as string,
        agentId: record.agentId as unknown as string,
        descriptor: null,
        descriptorVersion: null,
        sessionKey: record.sessionKey as unknown as string,
        state: 'open',
        sessionOpen: false,
        createdAt: at,
        lastActivityAt: at,
        closedAt: null,
      };
      this.addOtherPurpose(row, record.purpose);
      return Promise.resolve(recordOf(row));
    };
    const openOf = (match: OpenConversationMatch): ConversationRecord | undefined =>
      [...this.conversations.values()]
        .map((row) => recordOf(row))
        .filter((row) => isOpenMatch(row, match))
        .toSorted(lastActiveFirst)[0];
    const matching = (match: OpenConversationMatch): ConversationRecord[] =>
      [...this.conversations.values()]
        .map((row) => recordOf(row))
        .filter((row) => isMatch(row, match))
        .toSorted(lastActiveFirst);
    return {
      create,
      listOf: (match, limit, after, q) =>
        Promise.resolve(
          matching(match)
            .filter((row) => matchesQuery(row, q))
            .filter((row) => after === undefined || lastActiveFirst(after, row) < 0)
            .slice(0, limit),
        ),
      pinnedOf: (match, limit, q) =>
        Promise.resolve(
          matching(match)
            .filter((row) => row.pinnedAt != null && matchesQuery(row, q))
            .toSorted(pinnedLastFirst)
            .slice(0, limit),
        ),
      rename: (id, name) => label(id, { name }),
      pin: (id, at) => label(id, { pinnedAt: at }),
      countOpen: (match) =>
        Promise.resolve(matching(match).filter((row) => row.state === 'open').length),
      get: (id) => {
        const row = this.conversations.get(id);
        return Promise.resolve(row === undefined ? null : recordOf(row));
      },
      touch: (id, at) => this.touch(id, at),
      close: (id, at) => {
        const row = this.conversations.get(id);
        if (row?.state !== 'open') return Promise.resolve(false);
        this.conversations.set(id, { ...row, state: 'closed', closedAt: at });
        return Promise.resolve(true);
      },
      closedSince: (purposes, since) =>
        Promise.resolve(
          [...this.conversations.values()]
            .filter(
              (row) =>
                row.state === 'closed' &&
                row.closedAt !== null &&
                row.closedAt < since &&
                purposes.includes(recordOf(row).purpose),
            )
            .map((row) => row.id),
        ),
      findOpen: (match) => Promise.resolve(openOf(match) ?? null),
      // The look and the write in one turn of the event loop, as the Prisma store's lock keeps them.
      createUnlessOpen: async (record, match) => {
        const open = openOf(match);
        if (open !== undefined) return { record: open, created: false };
        return { record: await create(record), created: true };
      },
    };
  }

  // A row another purpose wrote into the shared table.
  addOtherPurpose(row: StoredConversation, purpose: string): void {
    this.conversations.set(row.id, clone(row));
    this.otherPurposes.set(row.id, purpose);
  }

  private mine(id: string): StoredConversation | undefined {
    return this.otherPurposes.has(id) ? undefined : this.conversations.get(id);
  }

  private rows(): StoredConversation[] {
    return [...this.conversations.values()].filter((row) => !this.otherPurposes.has(row.id));
  }

  get(id: string): Promise<StoredConversation | null> {
    const row = this.mine(id);
    return Promise.resolve(row === undefined ? null : clone(row));
  }

  private patch(id: string, patch: Partial<StoredConversation>): void {
    const row = this.mine(id);
    if (row !== undefined) this.conversations.set(id, { ...row, ...patch });
  }

  setDescriptor(id: string, descriptor: unknown, version: number | null): Promise<void> {
    this.patch(id, { descriptor: clone(descriptor), descriptorVersion: version });
    return Promise.resolve();
  }

  setSessionOpen(id: string, open: boolean): Promise<void> {
    this.patch(id, { sessionOpen: open });
    return Promise.resolve();
  }

  touch(id: string, at: Date): Promise<void> {
    this.patch(id, { lastActivityAt: at });
    return Promise.resolve();
  }

  close(id: string, at: Date): Promise<boolean> {
    const row = this.mine(id);
    if (row?.state !== 'open') return Promise.resolve(false);
    this.patch(id, { state: 'closed', sessionOpen: false, closedAt: at });
    return Promise.resolve(true);
  }

  listOpen(limit: number): Promise<StoredConversation[]> {
    const rows = this.rows()
      .filter((row) => row.state === 'open')
      .toSorted((a, b) => a.lastActivityAt.getTime() - b.lastActivityAt.getTime())
      .slice(0, limit);
    return Promise.resolve(rows.map((row) => clone(row)));
  }

  idleBefore(before: Date, limit: number): Promise<string[]> {
    const ids = this.rows()
      .filter((row) => row.state === 'open' && row.lastActivityAt < before)
      .slice(0, limit)
      .map((row) => row.id);
    return Promise.resolve(ids);
  }

  addProposal(proposal: NewProposal): Promise<StoredProposal> {
    const row = { ...clone(proposal), createdAt: this.now() };
    this.proposalRows.set(row.id, row);
    return Promise.resolve({ ...clone(row), decisions: [] });
  }

  private withDecisions(row: Omit<StoredProposal, 'decisions'>): StoredProposal {
    return {
      ...clone(row),
      decisions: this.decisions.filter((d) => d.proposalId === row.id).map((d) => clone(d)),
    };
  }

  proposal(id: string): Promise<StoredProposal | null> {
    const row = this.proposalRows.get(id);
    return Promise.resolve(row === undefined ? null : this.withDecisions(row));
  }

  proposals(conversationId: string): Promise<StoredProposal[]> {
    const rows = [...this.proposalRows.values()]
      .filter((row) => row.conversationId === conversationId)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return Promise.resolve(rows.map((row) => this.withDecisions(row)));
  }

  decide(decision: StoredDecision): Promise<'written' | 'same' | 'conflict'> {
    const held = this.decisions.find(
      (d) => d.proposalId === decision.proposalId && d.field === decision.field,
    );
    if (held !== undefined) {
      return Promise.resolve(held.outcome === decision.outcome ? 'same' : 'conflict');
    }
    this.decisions.push(clone(decision));
    return Promise.resolve('written');
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    if (this.lease !== null && this.lease.until > now && this.lease.holder !== holder) {
      return Promise.resolve(false);
    }
    this.lease = { holder, until: now + ttlMs };
    return Promise.resolve(true);
  }

  releaseLease(holder: string): Promise<void> {
    if (this.lease?.holder === holder) this.lease = null;
    return Promise.resolve();
  }
}
