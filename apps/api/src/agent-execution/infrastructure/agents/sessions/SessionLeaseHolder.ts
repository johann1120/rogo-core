// The lease holder (_plans/mvp-rework/01-session-resume.md, Decision 1): one drive's hold on a
// session key. It takes the lease (waiting while another holder has it, failing CLOSED), renews
// it, hands each renewal on to the drive's leashes as a grant, fires `lost` when it can no longer
// prove it holds the key, and releases it only once every child of the drive has exited.
//
//   - acquire: one statement (the store's); held → poll every `acquirePollMs` up to the wait,
//     then `SessionBusyError`. A database error is thrown as it is: no lease, no run. A takeover
//     of an EXPIRED lease runs the caller's `settle` (the transcript check) first; refused, the
//     new lease is expired again at once (a zero-ms renewal, never a release — an expired lease
//     is never marked clean, so the next acquire runs the check again) and the wait goes on
//   - renew every `renewMs`; a renewal sent at `sentAt` grants `grantAfter(sentAt, now)` to each
//     leash. Zero rows → lost. A failed renewal is logged and the next one tried; the driver's own
//     copy of the deadline (`sentAt + grantMs` of the last good one) firing → lost
//   - lost: renewals stop, `lost` aborts with a `SessionLeaseLostError` (the leashes run their
//     ladder on it, the run aborts like a cancel), `session.lease_lost` is logged
//   - release: renewals stop, every adopted child is awaited (bounded); a lost lease, or a child
//     that would not end, is left to expire rather than marked released
//
// The timings come in as a constructor argument (`SESSION_LEASE_TIMINGS` in production), so the
// process specs run them short.

import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Logger } from 'pino';

import {
  assertLeaseTimings,
  grantAfter,
  type LeaseTakeover,
  SESSION_LEASE_TIMINGS,
  type SessionLeaseTimings,
} from '../../../core/domain/session-lease.js';
import {
  type ISessionLeaseStore,
  type SessionLeaseGrant,
  SessionLeaseLostError,
  type SessionLeash,
} from '../../../core/ports/SessionLease.port.js';
import { frameBound, type InFrame } from './frame-bound.js';
import { SessionBusyError } from './session-errors.js';

type HolderLogger = Pick<Logger, 'info' | 'warn' | 'debug'>;

export interface SessionLeaseAcquire {
  readonly store: ISessionLeaseStore;
  // `holderOf(...)`: `<api|worker>:<hostname>:<bootId>:<runId>`.
  readonly holder: string;
  readonly logger: HolderLogger;
  readonly timings?: SessionLeaseTimings;
  // How long to wait for a held key: a person's hosted open `hostedOpenWaitMs`, a background
  // open (recovery, a headless step) `acquireWaitMs`. Default: `acquireWaitMs`.
  readonly waitMs?: number;
  // The takeover proof for an EXPIRED lease: true when the transcript has stopped. Absent: no
  // check (a key with nothing on disk to watch).
  readonly settle?: (grant: SessionLeaseGrant) => Promise<boolean>;
  // Stops the wait (the run was cancelled while it waited).
  readonly signal?: AbortSignal;
  // A monotonic clock in ms (the specs' seam).
  readonly now?: () => number;
}

// Takes `key`'s lease for one drive, waiting while another holder has it.
export async function acquireSessionLease(
  key: string,
  options: SessionLeaseAcquire,
): Promise<SessionLeaseHolder> {
  const timings = options.timings ?? SESSION_LEASE_TIMINGS;
  assertLeaseTimings(timings);
  const now = options.now ?? (() => performance.now());
  const waitMs = options.waitMs ?? timings.acquireWaitMs;
  const giveUpAt = now() + waitMs;
  for (;;) {
    options.signal?.throwIfAborted();
    const sentAt = now();
    const grant = await options.store.acquire(key, options.holder, timings.ttlMs);
    if (grant !== null) {
      const held = new SessionLeaseHolder(grant, sentAt, {
        store: options.store,
        logger: options.logger,
        timings,
        now,
      });
      held.start();
      if (grant.takeover !== 'expired' || options.settle === undefined) return held;
      const settled = await options.settle(grant).catch((error: unknown) => {
        options.logger.warn({ key, err: error }, 'session.takeover.settle_failed');
        return false;
      });
      if (settled) return held;
      options.logger.warn({ key, epoch: grant.epoch }, 'session.takeover.transcript_moving');
      await held.expireNow();
    }
    const left = giveUpAt - now();
    if (left <= 0) throw new SessionBusyError(key);
    await sleep(Math.min(timings.acquirePollMs, left), undefined, {
      ...(options.signal !== undefined && { signal: options.signal }),
    });
  }
}

interface HolderDeps {
  readonly store: ISessionLeaseStore;
  readonly logger: HolderLogger;
  readonly timings: SessionLeaseTimings;
  readonly now: () => number;
}

export class SessionLeaseHolder implements SessionLeash {
  readonly key: string;
  readonly epoch: number;
  readonly takeover: LeaseTakeover;
  readonly timings: SessionLeaseTimings;
  private readonly controller = new AbortController();
  private readonly listeners = new Set<(grantMs: number) => void>();
  private readonly children = new Set<Promise<unknown>>();
  // When the last renewal that the database confirmed was SENT (monotonic ms).
  private lastSentAt: number;
  private renewTimer: NodeJS.Timeout | undefined;
  private deadlineTimer: NodeJS.Timeout | undefined;
  private stopped = false;
  private renewing = false;
  // The frame of the drive that took the lease — its change request, record and step — re-entered
  // for every line the holder writes, the renewal timer's and the deadline's included, so a lease
  // line is never keyed by the hashed session key alone (run-logging 3.6).
  private readonly inFrame: InFrame = frameBound();

  constructor(
    readonly grant: SessionLeaseGrant,
    sentAt: number,
    private readonly deps: HolderDeps,
  ) {
    this.key = grant.key;
    this.epoch = grant.epoch;
    this.takeover = grant.takeover;
    this.timings = deps.timings;
    this.lastSentAt = sentAt;
  }

  get lost(): AbortSignal {
    return this.controller.signal;
  }

  get isLost(): boolean {
    return this.controller.signal.aborted;
  }

  // Starts the renewals and the driver's own deadline.
  start(): void {
    this.armDeadline();
    this.renewTimer = setInterval(() => {
      void this.renewOnce();
    }, this.timings.renewMs);
  }

  onGrant(listener: (grantMs: number) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  currentGrantMs(): number {
    if (this.isLost) return 0;
    return grantAfter(this.timings, this.lastSentAt, this.deps.now());
  }

  adopt(exited: Promise<unknown>): void {
    const tracked = exited.then(
      () => null,
      // silent-catch-ok: only tracks the child until it exits; its owner awaits `exited` itself
      () => null,
    );
    this.children.add(tracked);
    void tracked.then(() => {
      this.children.delete(tracked);
    });
  }

  async assertHeld(): Promise<void> {
    if (this.isLost) throw this.lostError();
    const held = await this.deps.store.isHeld(this.key, this.epoch);
    if (!held) {
      this.lose('not_held');
      throw this.lostError();
    }
  }

  // One renewal, now. Exposed for the specs; the timer calls it every `renewMs`.
  async renewOnce(): Promise<void> {
    if (this.stopped || this.renewing) return;
    this.renewing = true;
    const sentAt = this.deps.now();
    try {
      const ok = await this.deps.store.renew(this.key, this.epoch, this.timings.ttlMs);
      // Released or lost while the renewal was out: nothing to grant.
      if (this.isStopped()) return;
      if (!ok) {
        this.lose('zero_rows');
        return;
      }
      this.lastSentAt = sentAt;
      this.armDeadline();
      const grantMs = grantAfter(this.timings, sentAt, this.deps.now());
      for (const listener of this.listeners) listener(grantMs);
    } catch (error) {
      // Not lost yet: the next renewal may get through before the deadline does.
      this.warn({ key: this.key, epoch: this.epoch, err: error }, 'session.lease.renew_failed');
    } finally {
      this.renewing = false;
    }
  }

  // Ends the hold: renewals stop, every child is awaited (bounded by the kill ladder and a
  // margin), and the lease is marked released — unless it was lost, or a child would not end,
  // when it is left to expire. True when it was released.
  async release(): Promise<boolean> {
    // Renewals go on while the children end: the lease must still be held when it is released.
    const ended = await this.childrenEnded(this.timings.ladderMs * 2 + 1000);
    this.stopTimers();
    if (!ended) {
      // A child has not exited: the lease is left to expire.
      this.warn(
        { key: this.key, epoch: this.epoch, children: this.children.size },
        'session.lease.release_skipped',
      );
      this.stopped = true;
      return false;
    }
    this.stopped = true;
    if (this.isLost) return false;
    try {
      const released = await this.deps.store.release(this.key, this.epoch);
      if (!released) this.lose('release_refused');
      return released;
    } catch (error) {
      this.warn({ key: this.key, epoch: this.epoch, err: error }, 'session.lease.release_failed');
      return false;
    }
  }

  // Expires the lease now without releasing it (a zero-ms renewal): what a refused takeover
  // leaves behind, so the next acquire takes it as EXPIRED and runs the settle check again.
  async expireNow(): Promise<void> {
    this.stopTimers();
    this.stopped = true;
    await this.deps.store.renew(this.key, this.epoch, 0).catch((error: unknown) => {
      // The lease then expires on its own clock instead of now; the failure is a line
      // (failure-logging 4.6).
      this.warn(
        { key: this.key, epoch: this.epoch, err: error },
        'session.lease.expire_now_failed',
      );
      return false;
    });
    this.lose('expired_by_holder', false);
  }

  private childrenEnded(withinMs: number): Promise<boolean> {
    if (this.children.size === 0) return Promise.resolve(true);
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, withinMs);
    });
    const all = Promise.all(this.children).then(() => true);
    return Promise.race([all, timeout]).finally(() => {
      clearTimeout(timer);
    });
  }

  private armDeadline(): void {
    clearTimeout(this.deadlineTimer);
    const at = this.lastSentAt + this.timings.grantMs;
    this.deadlineTimer = setTimeout(
      () => {
        this.lose('deadline');
      },
      Math.max(0, at - this.deps.now()),
    );
  }

  private warn(fields: Record<string, unknown>, msg: string): void {
    this.inFrame(() => {
      this.deps.logger.warn(fields, msg);
    });
  }

  private isStopped(): boolean {
    return this.stopped;
  }

  private stopTimers(): void {
    clearInterval(this.renewTimer);
    clearTimeout(this.deadlineTimer);
    this.renewTimer = undefined;
    this.deadlineTimer = undefined;
  }

  private lostError(): SessionLeaseLostError {
    const reason: unknown = this.controller.signal.reason;
    return reason instanceof SessionLeaseLostError
      ? reason
      : new SessionLeaseLostError(this.key, this.epoch, 'lost');
  }

  private lose(why: string, log = true): void {
    if (this.isLost) return;
    this.stopTimers();
    this.stopped = true;
    if (log) {
      this.warn({ key: this.key, epoch: this.epoch, why }, 'session.lease_lost');
    }
    this.controller.abort(new SessionLeaseLostError(this.key, this.epoch, why));
  }
}
