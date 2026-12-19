// The base conversation's record (_plans/mvp-rework/02-base-conversation.md, "Data model and
// migration"): one row per conversation of any purpose, in `agent_execution.conversations`. The
// conversation id is the purpose's own domain id (a target chat's id, later an intake's), so no
// foreign key moves. A purpose that keeps more (target chat's descriptor and session flag) reads
// and writes those through its own store, filtered on its own `purpose`; the base reads only what
// every purpose has.
//
// `state` says whether the conversation is open; what its current session is doing is
// `hosted_sessions.status`. A conversation outlives its sessions, so the two are kept apart.

export const CONVERSATION_STATES = ['open', 'closed'] as const;
export type ConversationState = (typeof CONVERSATION_STATES)[number];

export interface ConversationRecord {
  id: string;
  // What the conversation is for: `target_chat`, later `cr_intake`, `run_conversation`, …
  purpose: string;
  // The subject: its type (`form`, `work_item`, `merge_conflict`, …) and what points at it.
  type: string;
  ref: unknown;
  // Null where a purpose has none: an operator's retro, a bot follow-up, 04's headless row.
  customerId: string | null;
  openedBy: string | null;
  activityType: string | null;
  agentId: string | null;
  // Null until the conversation has a session (a headless intake, 04's row).
  sessionKey: string | null;
  state: ConversationState;
  createdAt: Date;
  lastActivityAt: Date;
  closedAt: Date | null;
  name?: string | null;
  pinnedAt?: Date | null;
}

export type NewConversationRecord = Omit<
  ConversationRecord,
  'state' | 'createdAt' | 'lastActivityAt' | 'closedAt' | 'name' | 'pinnedAt'
>;

export const CONVERSATION_NAME_MAX = 80;

export function matchesQuery(row: ConversationRecord, q: string | undefined): boolean {
  if (q === undefined || q === '') return true;
  const wanted = q.toLowerCase();
  const subject =
    typeof row.ref === 'object' && row.ref !== null
      ? (row.ref as Record<string, unknown>)['name']
      : undefined;
  return [row.name, typeof subject === 'string' ? subject : null].some(
    (text) => typeof text === 'string' && text.toLowerCase().includes(wanted),
  );
}

export function pinnedLastFirst(a: ConversationRecord, b: ConversationRecord): number {
  return (b.pinnedAt?.getTime() ?? 0) - (a.pinnedAt?.getTime() ?? 0) || lastActiveFirst(a, b);
}

// The conversation a person keeps open on one subject (the CR assistant's, one per person and CR:
// _plans/conversation-windows-and-detail-level.md 4.2): its purpose, its customer, who opened it,
// and the fields its `ref` holds (`{ changeRequestId }`), each equal to the row's.
export interface OpenConversationMatch {
  readonly purpose: string;
  readonly customerId: string;
  readonly openedBy: string;
  readonly ref: Readonly<Record<string, string>>;
}

export function isMatch(row: ConversationRecord, match: OpenConversationMatch): boolean {
  if (row.purpose !== match.purpose) return false;
  if (row.customerId !== match.customerId || row.openedBy !== match.openedBy) return false;
  const fields = new Map<string, unknown>(
    Object.entries(typeof row.ref === 'object' && row.ref !== null ? row.ref : {}),
  );
  return Object.entries(match.ref).every(([field, value]) => fields.get(field) === value);
}

// Whether a row is the open one a match names: `state` open, and every field equal.
export function isOpenMatch(row: ConversationRecord, match: OpenConversationMatch): boolean {
  return row.state === 'open' && isMatch(row, match);
}

// Of several that match (rows written before a purpose kept to one), the one used last first.
export function lastActiveFirst(a: ConversationPosition, b: ConversationPosition): number {
  return (
    b.lastActivityAt.getTime() - a.lastActivityAt.getTime() ||
    b.createdAt.getTime() - a.createdAt.getTime() ||
    b.id.localeCompare(a.id)
  );
}

export interface ConversationPosition {
  lastActivityAt: Date;
  createdAt: Date;
  id: string;
}

export interface ConversationStore {
  // Writes the row, open, with its purpose; a second row under one id is refused.
  create(record: NewConversationRecord): Promise<ConversationRecord>;
  // A row of any purpose; null when there is none.
  get(id: string): Promise<ConversationRecord | null>;
  touch(id: string, at: Date): Promise<void>;
  // Closes an open one; false when it was not open (or is not there).
  close(id: string, at: Date): Promise<boolean>;
  // The ids of the closed conversations of these purposes closed before `since` (the workspace
  // sweep, _plans/chats-read-code.md 1.6); open rows never. No purposes: none.
  closedSince(purposes: readonly string[], since: Date): Promise<string[]>;
  // The open row a match names (`isOpenMatch`), the one used last when several do; null when none
  // is open. A closed one never.
  findOpen(match: OpenConversationMatch): Promise<ConversationRecord | null>;
  listOf(
    match: OpenConversationMatch,
    limit: number,
    after?: ConversationPosition,
    q?: string,
  ): Promise<ConversationRecord[]>;
  pinnedOf(match: OpenConversationMatch, limit: number, q?: string): Promise<ConversationRecord[]>;
  rename(id: string, name: string | null): Promise<boolean>;
  pin(id: string, at: Date | null): Promise<boolean>;
  countOpen(match: OpenConversationMatch): Promise<number>;
  // Writes the row unless one the match names is open, which it hands back instead (`created`
  // false). One writer per match at a time, so two at once write one row.
  createUnlessOpen(
    record: NewConversationRecord,
    match: OpenConversationMatch,
  ): Promise<{ record: ConversationRecord; created: boolean }>;
}

let _impl: ConversationStore | undefined;

export function registerConversationStore(impl: ConversationStore): void {
  _impl = impl;
}

export function getConversationStore(): ConversationStore {
  if (!_impl) {
    throw new Error('ConversationStore not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

// Undefined where none is wired (a spec): a headless run then keeps no conversation row.
export function findConversationStore(): ConversationStore | undefined {
  return _impl;
}

export function resetConversationStore(): void {
  _impl = undefined;
}
