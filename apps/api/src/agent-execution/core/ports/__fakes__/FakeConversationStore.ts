// Conversation records in memory, kept to what Postgres keeps: one row per id, a close only of an
// open one.

import {
  type ConversationPosition,
  type ConversationRecord,
  type ConversationStore,
  isMatch,
  isOpenMatch,
  lastActiveFirst,
  type NewConversationRecord,
  type OpenConversationMatch,
} from '../ConversationStore.port.js';

const clone = <T>(value: T): T => structuredClone(value);

export class FakeConversationStore implements ConversationStore {
  readonly rows = new Map<string, ConversationRecord>();
  private tick = 0;

  // Strictly increasing, so two rows made in one millisecond still sort.
  private now(): Date {
    this.tick += 1;
    return new Date(Date.now() + this.tick);
  }

  create(record: NewConversationRecord): Promise<ConversationRecord> {
    if (this.rows.has(record.id)) {
      return Promise.reject(new Error(`a conversation ${record.id} already exists`));
    }
    const at = this.now();
    const row: ConversationRecord = {
      ...clone(record),
      state: 'open',
      createdAt: at,
      lastActivityAt: at,
      closedAt: null,
    };
    this.rows.set(row.id, row);
    return Promise.resolve(clone(row));
  }

  get(id: string): Promise<ConversationRecord | null> {
    const row = this.rows.get(id);
    return Promise.resolve(row === undefined ? null : clone(row));
  }

  touch(id: string, at: Date): Promise<void> {
    const row = this.rows.get(id);
    if (row !== undefined) this.rows.set(id, { ...row, lastActivityAt: at });
    return Promise.resolve();
  }

  close(id: string, at: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row?.state !== 'open') return Promise.resolve(false);
    this.rows.set(id, { ...row, state: 'closed', closedAt: at });
    return Promise.resolve(true);
  }

  closedSince(purposes: readonly string[], since: Date): Promise<string[]> {
    const ids = [...this.rows.values()]
      .filter(
        (row) =>
          row.state === 'closed' &&
          row.closedAt !== null &&
          row.closedAt < since &&
          purposes.includes(row.purpose),
      )
      .map((row) => row.id);
    return Promise.resolve(ids);
  }

  findOpen(match: OpenConversationMatch): Promise<ConversationRecord | null> {
    const row = this.openOf(match);
    return Promise.resolve(row === undefined ? null : clone(row));
  }

  listOf(
    match: OpenConversationMatch,
    limit: number,
    after?: ConversationPosition,
  ): Promise<ConversationRecord[]> {
    const rows = [...this.rows.values()]
      .filter((row) => isMatch(row, match))
      .filter((row) => after === undefined || lastActiveFirst(after, row) < 0)
      .toSorted(lastActiveFirst)
      .slice(0, limit);
    return Promise.resolve(rows.map((row) => clone(row)));
  }

  countOpen(match: OpenConversationMatch): Promise<number> {
    const open = [...this.rows.values()].filter((row) => isOpenMatch(row, match));
    return Promise.resolve(open.length);
  }

  // The look and the write in one turn of the event loop: nothing runs between them, as Postgres's
  // lock keeps a second writer out.
  async createUnlessOpen(
    record: NewConversationRecord,
    match: OpenConversationMatch,
  ): Promise<{ record: ConversationRecord; created: boolean }> {
    const open = this.openOf(match);
    if (open !== undefined) return { record: clone(open), created: false };
    return { record: await this.create(record), created: true };
  }

  private openOf(match: OpenConversationMatch): ConversationRecord | undefined {
    return [...this.rows.values()]
      .filter((row) => isOpenMatch(row, match))
      .toSorted(lastActiveFirst)[0];
  }
}
