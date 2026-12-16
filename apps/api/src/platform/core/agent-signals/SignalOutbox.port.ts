// The signal outbox, shared by every agent interface (_plans/change-request-agent-interface.md,
// 5.3; _plans/work-tracking-agent-interface.md, 4.3, Notes "Open: which outbox"): every signal a
// watch decides — `cr.signal.*` and `work.signal.*` — written once under its cause key before it
// is published, so a signal survives a crash between the write and the publish (boot and the
// sweep publish what is unpublished) and a second source event of the same cause writes nothing.
// The row's id is the published event's `eventId`, which bot hooks dedupe on. `recent_signals`
// and `recent_work_signals` read it back.
//
// The same physical table also carries generic event deliveries behind EventDelivery.port.
// Every signal read and mark is restricted to delivery_kind=signal, independently of type.
//
// One table for both interfaces: a row names its subject (the change request, work item or
// proposal it is about) and, apart from that, the change request it concerns when there is one.
// The port is untyped in `type` and `data`; each interface narrows its own rows
// (`change-requests/core/agent-interface/cr-signal-rows.ts`) and reads, relays and lists only its
// own type prefix, so neither publishes the other's signals.
//
// Writing in the caller's transaction: `write` is one statement of its own. A caller whose own
// write must commit with the signal ("the outbox row and its event id are written in one
// transaction") hands the `NewSignal` to its own store, whose Prisma adapter writes it with
// `PrismaSignalOutbox.writeIn(tx, signal)` inside that store's transaction — so the port stays
// free of Prisma types and core never sees a transaction client.
//
// A row carries ids, the state, the cause, the suggested tool and a pending approval's link —
// never record content (rule.bot-hooks-signed-and-scoped).
//
// In memory in `__fakes__/InMemorySignalOutbox.ts`, Postgres in
// `platform/infrastructure/data/prisma/PrismaSignalOutbox.ts`; one contract
// (test/port-contracts/SignalOutbox.contract.ts) holds both to it.

export type SignalSubjectKind = 'change_request' | 'work_item' | 'work_item_proposal';

// What the signal is about: the entity a watch reads its newest signal of.
export interface SignalSubject {
  kind: SignalSubjectKind;
  id: string;
}

export interface SignalRow {
  // The signal's id: `data.signalId` and the published event's `eventId`.
  id: string;
  // `cr.signal.*` or `work.signal.*`.
  type: string;
  subject: SignalSubject;
  // The change request the signal concerns; the subject's id for a change request's signal, null
  // for a work signal about no change request.
  changeRequestId: string | null;
  customerId: string;
  // Unique: one signal per cause.
  causeKey: string;
  data: Record<string, unknown>;
  createdAt: Date;
  // Null until it reached `rogo:events`.
  publishedAt: Date | null;
  // Failed publish tries, and the last one's error.
  attempts: number;
  lastError: string | null;
}

export interface NewSignal {
  id: string;
  type: string;
  subject: SignalSubject;
  changeRequestId: string | null;
  customerId: string;
  causeKey: string;
  data: Record<string, unknown>;
  at: Date;
}

export interface UnpublishedFilter {
  // Only types starting with it: an interface relays its own signals.
  typePrefix?: string;
}

export interface RecentSignalsFilter {
  changeRequestId?: string;
  // The customer the signals are of (`recent_work_signals` lists one customer's).
  customerId?: string;
  subject?: SignalSubject;
  types?: readonly string[];
  // Only types starting with it: an interface lists its own signals.
  typePrefix?: string;
  // Written at or after.
  since?: Date;
  limit: number;
}

export interface SignalOutbox {
  // Writes the row, in one statement with its unique cause key: null when a row of that cause
  // (or that id) already exists (nothing is written then).
  write(signal: NewSignal): Promise<SignalRow | null>;
  // The subject's newest row, by when it was written; null when it has none.
  newestOf(subject: SignalSubject): Promise<SignalRow | null>;
  // Rows not yet published, oldest first, at most `limit`.
  unpublished(limit: number, filter?: UnpublishedFilter): Promise<SignalRow[]>;
  // Marks it once: a second mark keeps the first time.
  markPublished(id: string, at: Date): Promise<void>;
  markFailed(id: string, error: string): Promise<void>;
  // Newest first, at most `limit`.
  recent(filter: RecentSignalsFilter): Promise<SignalRow[]>;
  // Runs `relay` while no other process runs one of the same `lane`: one publisher per lane at a
  // time across processes, so each interface's relay excludes only its own. Null, without running
  // it, when another holds the lane.
  exclusively<T>(relay: () => Promise<T>, lane?: string): Promise<T | null>;
}

let _impl: SignalOutbox | undefined;

export function registerSignalOutbox(impl: SignalOutbox): void {
  _impl = impl;
}

export function getSignalOutbox(): SignalOutbox {
  if (!_impl) throw new Error('SignalOutbox not wired. Call wireApiPorts() first.');
  return _impl;
}

export function resetSignalOutbox(): void {
  _impl = undefined;
}
