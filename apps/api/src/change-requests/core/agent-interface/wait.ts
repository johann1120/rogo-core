// `cr_wait`'s rule (_plans/agent-cr-wait-note-and-step-handoff.md 1.2): wait on one change request
// until there is news — a new `cr.signal.*`, or its cause, step or state moved — the timeout, or
// the call's abort. Signals cover parks, stuck, failed, ended and finished, not "the step moved
// on", so the wait also wakes on a change of its facts.
//
// It polls: the signal outbox is the record (as `intervention-watch.ts` polls the slot, for the
// same reason), so no pub/sub. Each poll reads the outbox from the cursor and a cheap marker of
// the change request (its CR store document's version); its facts are read again only when the
// marker moved, since a facts read is its customer's whole in-flight view with every attention
// item's offers read fresh. A pure loop over narrow readers and a clock, so specs drive it with
// fakes; the readers are the caller's (`features/agent-interface/signal-tools.ts`), the facts the
// ones `explain_cr` computes, so a cause keys alike everywhere.

import type { CrFacts } from '@rogo/api-schemas';
import { getSignalOutbox } from '../../../platform/core/agent-signals/SignalOutbox.port.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';
import { getCrStore } from '../ports/CrStore.port.js';
import { CR_SIGNAL_PREFIX, type CrSignalRow, crSignalRow } from './cr-signal-rows.js';
import { causeKeyOf } from './facts.js';

export const CR_WAIT_POLL_MS = 3000;

export interface CrWaitDeps {
  // Its facts now, as `explain_cr` computes them; null when it is not in flight.
  readonly facts: (changeRequestId: string, viewer: Viewer) => Promise<CrFacts | null>;
  // A cheap marker that moves whenever its facts may have; null when there is none to read.
  readonly marker: (changeRequestId: string) => Promise<number | null>;
  // Its `cr.signal.*` rows written at or after `since` (inclusive), newest first.
  readonly signals: (changeRequestId: string, since: Date) => Promise<readonly CrSignalRow[]>;
  readonly now: () => number;
  // Resolves after `ms`, or at once when `signal` aborts.
  readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  readonly pollMs?: number;
}

export interface CrWaitCursorAt {
  readonly at: Date;
  readonly seenIds: readonly string[];
}

export interface CrWaitRequest {
  readonly changeRequestId: string;
  // Absent: from now.
  readonly cursor?: CrWaitCursorAt;
  readonly timeoutMs: number;
}

export type CrWaitWake = 'signal' | 'changed' | 'timeout' | 'aborted';

export interface CrWaitOutcome {
  readonly woke: CrWaitWake;
  // The new signals, newest first; empty unless `woke` is `signal`.
  readonly signals: readonly CrSignalRow[];
  readonly facts: CrFacts | null;
  readonly cursor: CrWaitCursorAt;
}

// What a wake on facts compares: the state, the status, the cause's key and the step (activity
// type, phase, cycle). `says` and `since` move with these; nothing else is news.
export function factsFingerprint(facts: CrFacts | null): string {
  if (facts === null) return 'none';
  return JSON.stringify([
    facts.status,
    facts.state,
    causeKeyOf(facts),
    facts.step.activityType,
    facts.step.phase?.number ?? null,
    facts.step.cycle?.number ?? null,
  ]);
}

// The rows not yet told: the outbox's `since` is inclusive, so a row at the cursor's time whose id
// was seen there is dropped; anything older cannot be returned for `since`.
function unseen(rows: readonly CrSignalRow[], cursor: CrWaitCursorAt): CrSignalRow[] {
  const seen = new Set(cursor.seenIds);
  const at = cursor.at.getTime();
  return rows.filter((row) => row.createdAt.getTime() >= at && !seen.has(row.id));
}

// The cursor after `fresh`: the newest one's time, and every id seen at it — the earlier ones too
// when it is still the cursor's time.
function cursorAfter(fresh: readonly CrSignalRow[], cursor: CrWaitCursorAt): CrWaitCursorAt {
  const newest = Math.max(...fresh.map((row) => row.createdAt.getTime()));
  const atNewest = fresh.filter((row) => row.createdAt.getTime() === newest).map((row) => row.id);
  const kept = newest === cursor.at.getTime() ? cursor.seenIds : [];
  return { at: new Date(newest), seenIds: [...new Set([...kept, ...atNewest])] };
}

export async function waitForCr(
  deps: CrWaitDeps,
  request: CrWaitRequest,
  viewer: Viewer,
  signal?: AbortSignal,
): Promise<CrWaitOutcome> {
  const id = request.changeRequestId;
  const pollMs = deps.pollMs ?? CR_WAIT_POLL_MS;
  const started = deps.now();
  const deadline = started + request.timeoutMs;
  const cursor: CrWaitCursorAt = request.cursor ?? { at: new Date(started), seenIds: [] };
  let facts = await deps.facts(id, viewer);
  const fingerprint = factsFingerprint(facts);
  let marker = await deps.marker(id);

  for (;;) {
    if (signal?.aborted === true) return { woke: 'aborted', signals: [], facts, cursor };
    const fresh = unseen(await deps.signals(id, cursor.at), cursor);
    if (fresh.length > 0) {
      return {
        woke: 'signal',
        signals: fresh,
        facts: await deps.facts(id, viewer),
        cursor: cursorAfter(fresh, cursor),
      };
    }
    const now = await deps.marker(id);
    if (now !== marker) {
      marker = now;
      facts = await deps.facts(id, viewer);
      if (factsFingerprint(facts) !== fingerprint) {
        return { woke: 'changed', signals: [], facts, cursor };
      }
    }
    const left = deadline - deps.now();
    if (left <= 0) return { woke: 'timeout', signals: [], facts, cursor };
    await deps.sleep(Math.min(pollMs, left), signal);
  }
}

// The readers the running api polls with (the caller adds the facts): the CR store document's
// version — its progress's, read alone, else the document's — and the change request's
// `cr.signal.*` rows of the outbox from `since`.
const WAIT_LIMIT = 200;

export async function crWaitMarker(changeRequestId: string): Promise<number | null> {
  const store = getCrStore();
  const progress = await store.progressOf([changeRequestId]);
  const found = progress.get(changeRequestId);
  if (found !== undefined) return found.version;
  const read = await store.read(changeRequestId);
  return read?.version ?? null;
}

export async function crWaitSignals(changeRequestId: string, since: Date): Promise<CrSignalRow[]> {
  const rows = await getSignalOutbox().recent({
    changeRequestId,
    typePrefix: CR_SIGNAL_PREFIX,
    since,
    limit: WAIT_LIMIT,
  });
  return rows.map((row) => crSignalRow(row));
}

// The default sleep: a timer, cut short by the abort.
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}
