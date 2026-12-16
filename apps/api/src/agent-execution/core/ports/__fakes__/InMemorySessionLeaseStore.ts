// The session lease store in memory — a TEST DOUBLE (production code may not import `__fakes__`).
// The same rules as the Prisma store's statements (`SessionLease.port.ts`), on an injectable clock
// standing in for the database's `now()`, with failure injection for the specs that break a lease:
//
//   - `failNext('renew', error)` — the next renew throws (the database is down)
//   - `failNext('renew', 'zero_rows')` — the next renew finds no row to update (lease lost)
//   - any operation may be failed the same way; `failAll(op, …)` keeps failing until `heal(op)`
//
// One instance shared by two hosts in a spec is "the database" they both reach.

import { takeoverOf } from '../../domain/session-lease.js';
import type {
  ISessionLeaseStore,
  SessionLeaseGrant,
  SessionLeaseRow,
} from '../SessionLease.port.js';

type Op = 'acquire' | 'renew' | 'release' | 'isHeld' | 'read';
type Failure = Error | 'zero_rows';

interface Row {
  key: string;
  epoch: number;
  holder: string;
  acquiredAt: number;
  renewedAt: number;
  expiresAt: number;
  releasedAt: number | null;
}

export class InMemorySessionLeaseStore implements ISessionLeaseStore {
  readonly rows = new Map<string, Row>();
  readonly calls: { op: Op; key: string; epoch?: number }[] = [];
  private readonly once = new Map<Op, Failure[]>();
  private readonly always = new Map<Op, Failure>();

  // `now` is the database's clock (ms since the epoch); the default is the process's own.
  constructor(private readonly now: () => number = () => Date.now()) {}

  failNext(op: Op, failure: Failure): void {
    const queued = this.once.get(op) ?? [];
    queued.push(failure);
    this.once.set(op, queued);
  }

  failAll(op: Op, failure: Failure): void {
    this.always.set(op, failure);
  }

  heal(op: Op): void {
    this.always.delete(op);
    this.once.delete(op);
  }

  // Whether `epoch` holds `key` right now — the fence every lease-guarded write checks.
  holds(key: string, epoch: number): boolean {
    const row = this.rows.get(key);
    return row?.epoch === epoch && row.releasedAt === null && row.expiresAt > this.now();
  }

  acquire(key: string, holder: string, ttlMs: number): Promise<SessionLeaseGrant | null> {
    this.calls.push({ op: 'acquire', key });
    const failure = this.failure('acquire');
    if (failure instanceof Error) return Promise.reject(failure);
    if (failure === 'zero_rows') return Promise.resolve(null);
    const now = this.now();
    const old = this.rows.get(key);
    if (old?.releasedAt === null && old.expiresAt >= now) {
      return Promise.resolve(null);
    }
    const row: Row = {
      key,
      epoch: (old?.epoch ?? 0) + 1,
      holder,
      acquiredAt: now,
      renewedAt: now,
      expiresAt: now + ttlMs,
      releasedAt: null,
    };
    this.rows.set(key, row);
    const previous =
      old === undefined
        ? null
        : {
            releasedAt: old.releasedAt === null ? null : new Date(old.releasedAt),
            expiresAt: new Date(old.expiresAt),
          };
    return Promise.resolve({
      key,
      epoch: row.epoch,
      holder,
      expiresAt: new Date(row.expiresAt),
      previous,
      takeover: takeoverOf(previous),
    });
  }

  renew(key: string, epoch: number, ttlMs: number): Promise<boolean> {
    this.calls.push({ op: 'renew', key, epoch });
    const failure = this.failure('renew');
    if (failure instanceof Error) return Promise.reject(failure);
    if (failure === 'zero_rows' || !this.holds(key, epoch)) return Promise.resolve(false);
    const row = this.rows.get(key);
    if (row === undefined) return Promise.resolve(false);
    const now = this.now();
    row.renewedAt = now;
    row.expiresAt = now + ttlMs;
    return Promise.resolve(true);
  }

  release(key: string, epoch: number): Promise<boolean> {
    this.calls.push({ op: 'release', key, epoch });
    const failure = this.failure('release');
    if (failure instanceof Error) return Promise.reject(failure);
    if (failure === 'zero_rows' || !this.holds(key, epoch)) return Promise.resolve(false);
    const row = this.rows.get(key);
    if (row === undefined) return Promise.resolve(false);
    row.releasedAt = this.now();
    return Promise.resolve(true);
  }

  isHeld(key: string, epoch: number): Promise<boolean> {
    this.calls.push({ op: 'isHeld', key, epoch });
    const failure = this.failure('isHeld');
    if (failure instanceof Error) return Promise.reject(failure);
    if (failure === 'zero_rows') return Promise.resolve(false);
    return Promise.resolve(this.holds(key, epoch));
  }

  read(key: string): Promise<SessionLeaseRow | null> {
    this.calls.push({ op: 'read', key });
    const failure = this.failure('read');
    if (failure instanceof Error) return Promise.reject(failure);
    const row = this.rows.get(key);
    if (failure === 'zero_rows' || row === undefined) return Promise.resolve(null);
    return Promise.resolve({
      key: row.key,
      epoch: row.epoch,
      holder: row.holder,
      acquiredAt: new Date(row.acquiredAt),
      renewedAt: new Date(row.renewedAt),
      expiresAt: new Date(row.expiresAt),
      releasedAt: row.releasedAt === null ? null : new Date(row.releasedAt),
    });
  }

  private failure(op: Op): Failure | undefined {
    const queued = this.once.get(op);
    if (queued !== undefined && queued.length > 0) return queued.shift();
    return this.always.get(op);
  }
}
