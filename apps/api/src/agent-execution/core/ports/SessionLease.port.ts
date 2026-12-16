// The session lease (_plans/mvp-rework/01-session-resume.md, Decision 1): the right to drive a
// session key, with a fencing epoch. One driver at a time, so a session's history never splits.
// It FAILS CLOSED, unlike the subscription lease: no lease, no run; a lost lease stops the run.
//
// Every time is the database's (`now()`), never a process clock:
//   - acquire is one statement: a free key (no row, released, or expired) is taken and its epoch
//     goes up by one; a held key gives nothing back. The previous row's `released_at` and
//     `expires_at` come back, so the caller knows whether it took over an EXPIRED lease (which
//     runs the settle check and the fork rule) or a released one (which does not)
//   - renew, release and `isHeld` need the caller's epoch AND an unexpired, unreleased row: a late
//     call by an old epoch, or by a holder whose lease already expired, changes nothing — an
//     expired lease is never marked clean
//
// The Prisma store is wired in both the api and the worker; nothing wired is an error, never a
// silent in-memory fallback. The in-memory store is a test double under `__fakes__`.

import type { LeaseTakeover, SessionLeaseTimings } from '../domain/session-lease.js';

export interface SessionLeaseGrant {
  readonly key: string;
  readonly epoch: number;
  readonly holder: string;
  readonly expiresAt: Date;
  // The row this acquire replaced, or null when the key had none.
  readonly previous: { readonly releasedAt: Date | null; readonly expiresAt: Date } | null;
  // What `previous` says this acquire took over (`takeoverOf`).
  readonly takeover: LeaseTakeover;
}

export interface SessionLeaseRow {
  readonly key: string;
  readonly epoch: number;
  readonly holder: string;
  readonly acquiredAt: Date;
  readonly renewedAt: Date;
  readonly expiresAt: Date;
  readonly releasedAt: Date | null;
}

export interface ISessionLeaseStore {
  // Takes the key when it is free; null when another holder's lease is live.
  acquire(key: string, holder: string, ttlMs: number): Promise<SessionLeaseGrant | null>;
  // Extends the caller's lease; false when it is lost (another epoch, released or expired).
  renew(key: string, epoch: number, ttlMs: number): Promise<boolean>;
  // Marks the caller's lease released, after its child has exited; false when it was already
  // lost — an expired lease stays unreleased, so its takeover still counts as expired.
  release(key: string, epoch: number): Promise<boolean>;
  // Whether the caller still holds the key under this epoch, unexpired.
  isHeld(key: string, epoch: number): Promise<boolean>;
  // The key's row as it is, for recovery and diagnostics.
  read(key: string): Promise<SessionLeaseRow | null>;
}

// A drive that lost its lease: a zero-row renewal, or the driver's own copy of the deadline
// passed. It aborts the run like a cancel. An error that caused it rides as its `cause`.
export class SessionLeaseLostError extends Error {
  constructor(
    readonly key: string,
    readonly epoch: number,
    why: string,
    options?: ErrorOptions,
  ) {
    super(`session lease lost for ${key} (epoch ${String(epoch)}): ${why}`, options);
    this.name = 'SessionLeaseLostError';
  }
}

// The anchor a drive must write once its run returned — the `budget_continuation` end — could not
// be written: the store threw on every try (_plans/cr-diagnosis-finds-the-cause.md 1.2, 1b.2).
// A lost lease to everything that classifies one (`endOfError`, `interruptCauseOf`), so recovery
// is a lost lease's: the anchor is written `interrupted`, the step parks interrupted and the
// Dispatcher resumes it. The store's error is its `cause`, so the park can say what happened.
// A write the fence refused (another epoch holds the key) is a plain `SessionLeaseLostError`.
export class SessionAnchorWriteError extends SessionLeaseLostError {
  constructor(key: string, epoch: number, options?: ErrorOptions) {
    super(key, epoch, 'the session could not be saved after the run', options);
    this.name = 'SessionAnchorWriteError';
  }
}

// The anchor-write failure in an error's cause chain, or null when there is none.
export function anchorWriteErrorOf(error: unknown): SessionAnchorWriteError | null {
  const seen = new Set<unknown>();
  for (let current: unknown = error; current instanceof Error; current = current.cause) {
    if (seen.has(current)) return null;
    seen.add(current);
    if (current instanceof SessionAnchorWriteError) return current;
  }
  return null;
}

// What a running drive carries: the key and epoch it holds, a signal that fires when the lease is
// lost, the grants for each leash of the drive, and the check the submit gate runs first.
export interface SessionLeash {
  readonly key: string;
  readonly epoch: number;
  // What the acquire took over — `expired` runs the settle check and, where the harness forks,
  // resumes as a fork (Decision 1, layers 3-4).
  readonly takeover: LeaseTakeover;
  // The timings the lease runs on (the leash's kill ladder among them).
  readonly timings: SessionLeaseTimings;
  readonly lost: AbortSignal;
  // Called with each grant (ms the child may run past now); returns the unsubscribe.
  onGrant(listener: (grantMs: number) => void): () => void;
  // The grant as it stands now: what a child spawned now may run (its first grant, at spawn).
  currentGrantMs(): number;
  // A child of the drive, until it exits: the release waits for every one, so a lease is only
  // ever marked clean once nothing it covered can still write.
  adopt(exited: Promise<unknown>): void;
  // Throws `SessionLeaseLostError` unless the lease is still held under this epoch.
  assertHeld(): Promise<void>;
}

let _impl: ISessionLeaseStore | undefined;

export function registerSessionLeaseStore(impl: ISessionLeaseStore): void {
  _impl = impl;
}

// Throws when nothing is wired: a run that cannot take a lease does not start.
export function getSessionLeaseStore(): ISessionLeaseStore {
  if (_impl === undefined) {
    throw new Error(
      'No session lease store is wired (registerSessionLeaseStore): the api and the worker register the Prisma store; a spec registers InMemorySessionLeaseStore.',
    );
  }
  return _impl;
}

export function resetSessionLeaseStore(): void {
  _impl = undefined;
}
