// The session lease's timing and arithmetic (_plans/mvp-rework/01-session-resume.md, Decision 1).
// One driver at a time per session key: a row in `agent_execution.session_leases` with a fencing
// epoch, renewed while the drive runs, and a leash that kills the harness child when the driver
// stops proving it holds the lease.
//
// The timings are code constants, NOT settings, although every tunable is one
// (`platform/core/domain/settings/setting.ts`): the margin between the child's death and the
// row's expiry rests on the arithmetic between them (TTL − grant − kill ladder = 20 s), which an
// override of one alone would break. A holder takes them as a constructor argument, so the
// process specs run them short; `assertLeaseTimings` refuses a set whose margin is gone.

export interface SessionLeaseTimings {
  // How long a lease lasts past its last acquire or renewal (database time).
  readonly ttlMs: number;
  // How often the holder renews.
  readonly renewMs: number;
  // How long the leash lets the child run past a grant, measured from when the renewal was SENT.
  readonly grantMs: number;
  // TERM, then KILL this long after.
  readonly ladderMs: number;
  // How long a background open waits for a held key before `SessionBusyError`.
  readonly acquireWaitMs: number;
  // How long a person's hosted open waits before its 409.
  readonly hostedOpenWaitMs: number;
  // How often a waiting acquire tries again.
  readonly acquirePollMs: number;
  // The pause between the two transcript snapshots of a takeover's settle check.
  readonly takeoverSettleMs: number;
}

// TTL 60 s · renew 15 s · grant 35 s · ladder 5 s · acquire wait TTL + 5 s · settle 3 s (decided
// 2026-10-18). The child is dead at least 20 s before anyone can take the lease, and a hard death
// costs at most 60 s of waiting.
export const SESSION_LEASE_TIMINGS: SessionLeaseTimings = Object.freeze({
  ttlMs: 60_000,
  renewMs: 15_000,
  grantMs: 35_000,
  ladderMs: 5000,
  acquireWaitMs: 65_000,
  hostedOpenWaitMs: 10_000,
  acquirePollMs: 2000,
  takeoverSettleMs: 3000,
});

// How long before the row expires the child is dead at the latest, whatever the clocks say:
// the grant is measured from the renewal's send, which comes before the database set the expiry.
export function leaseMarginMs(timings: SessionLeaseTimings): number {
  return timings.ttlMs - timings.grantMs - timings.ladderMs;
}

// Throws on a set of timings that loses the guarantee: the child must be dead before the row
// expires, a grant must outlast the next renewal, and a waiting acquire must outwait a TTL.
export function assertLeaseTimings(timings: SessionLeaseTimings): void {
  const problems: string[] = [];
  if (leaseMarginMs(timings) <= 0) {
    problems.push(
      `ttlMs (${String(timings.ttlMs)}) must exceed grantMs + ladderMs (${String(timings.grantMs + timings.ladderMs)})`,
    );
  }
  if (timings.renewMs >= timings.grantMs) {
    problems.push(
      `renewMs (${String(timings.renewMs)}) must be shorter than grantMs (${String(timings.grantMs)})`,
    );
  }
  if (timings.acquireWaitMs <= timings.ttlMs) {
    problems.push(
      `acquireWaitMs (${String(timings.acquireWaitMs)}) must exceed ttlMs (${String(timings.ttlMs)})`,
    );
  }
  for (const [name, value] of Object.entries(timings)) {
    if (!Number.isFinite(value) || value <= 0) problems.push(`${name} must be a positive number`);
  }
  if (problems.length > 0) {
    throw new Error(`session lease timings refused: ${problems.join('; ')}`);
  }
}

// What the leash may run past a renewal that was sent at `sentAtMs` and acknowledged at `nowMs`
// (both on the driver's monotonic clock): the grant less the time the round trip took. Zero when
// the round trip took the whole grant.
export function grantAfter(timings: SessionLeaseTimings, sentAtMs: number, nowMs: number): number {
  return Math.max(0, timings.grantMs - Math.max(0, nowMs - sentAtMs));
}

// Who drives a session: the api (a hosted session) or the worker (a headless step).
export const SESSION_DRIVERS = ['api', 'worker'] as const;
export type SessionDriver = (typeof SESSION_DRIVERS)[number];

export function isSessionDriver(value: string): value is SessionDriver {
  return (SESSION_DRIVERS as readonly string[]).includes(value);
}

// A lease holder: `<api|worker>:<hostname>:<bootId>:<runId>`. The boot id tells this host's same
// driver from an older boot of it (whose leases are abandoned); the run id tells two drives of
// one process apart.
export interface LeaseHolder {
  readonly driver: SessionDriver;
  readonly hostname: string;
  readonly bootId: string;
  readonly runId: string;
}

const HOLDER_SEPARATOR = ':';
const HOLDER_MAX = 200;

export function holderOf(holder: LeaseHolder): string {
  const parts: [string, string][] = [
    ['driver', holder.driver],
    ['hostname', holder.hostname],
    ['bootId', holder.bootId],
    ['runId', holder.runId],
  ];
  for (const [name, part] of parts) {
    if (part.length === 0 || part.includes(HOLDER_SEPARATOR)) {
      throw new Error(`lease holder ${name} must be non-empty and contain no ':' (got '${part}')`);
    }
  }
  const text = [holder.driver, holder.hostname, holder.bootId, holder.runId].join(HOLDER_SEPARATOR);
  if (text.length > HOLDER_MAX) {
    throw new Error(`lease holder is longer than ${String(HOLDER_MAX)} characters: ${text}`);
  }
  return text;
}

// The holder a lease row names, or null when it is not one this code wrote.
export function parseHolder(text: string): LeaseHolder | null {
  const parts = text.split(HOLDER_SEPARATOR);
  if (parts.length !== 4) return null;
  const [driver, hostname, bootId, runId] = parts as [string, string, string, string];
  if (!isSessionDriver(driver)) return null;
  if (hostname === '' || bootId === '' || runId === '') return null;
  return { driver, hostname, bootId, runId };
}

// What an acquire took over: no row before (`fresh`), a lease its holder released cleanly
// (`released`), or one that EXPIRED under a holder that never released it (`expired`) — only
// that last one runs the takeover's settle check and, where the harness forks, the fork rule.
export type LeaseTakeover = 'fresh' | 'released' | 'expired';

export function takeoverOf(previous: { releasedAt: Date | null } | null): LeaseTakeover {
  if (previous === null) return 'fresh';
  return previous.releasedAt === null ? 'expired' : 'released';
}

// Whether a session's lease is abandoned as far as `me` is concerned (boot recovery, Decision 7):
// there is none, it was released, it expired, or it is held by this host's same driver under an
// older boot — a process that is gone. A lease a live holder holds (another worker, another host,
// this very boot) is not. `PrismaHostedSessionStore.parkAbandoned` states the same in SQL.
export function isAbandonedLease(
  lease: {
    readonly holder: string;
    readonly expiresAt: Date;
    readonly releasedAt: Date | null;
  } | null,
  me: Pick<LeaseHolder, 'driver' | 'hostname' | 'bootId'>,
  now: Date,
): boolean {
  if (lease?.releasedAt !== null) return true;
  if (lease.expiresAt.getTime() <= now.getTime()) return true;
  const holder = parseHolder(lease.holder);
  if (holder === null) return false;
  return (
    holder.driver === me.driver && holder.hostname === me.hostname && holder.bootId !== me.bootId
  );
}
