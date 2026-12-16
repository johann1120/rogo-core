// The hosted session store in memory: what the host keeps its rows in when no
// store is wired (`findHostedSessionStore`) — a unit test of a session, or a
// process with no database. A session opened against it resumes and raises
// its budget exactly as one opened against Postgres; only a restart forgets.
//
// Its fenced anchor writes and its boot recovery ask the session lease store
// (`getSessionLeaseStore`, wired in every process; a spec registers the
// in-memory one), under the same rules as the Prisma statements.

import type { FeatureRunOwner } from '../../../../change-requests/core/domain/run-owner.js';
import {
  isAbandonedLease,
  type LeaseHolder,
  type SessionDriver,
} from '../../../core/domain/session-lease.js';
import type {
  AnchorWrite,
  HostedSessionRow,
  HostedSessionStatus,
  IHostedSessionStore,
} from '../../../core/ports/HostedSessionStore.port.js';
import {
  getSessionLeaseStore,
  type ISessionLeaseStore,
} from '../../../core/ports/SessionLease.port.js';

export class InMemoryHostedSessionStore implements IHostedSessionStore {
  readonly rows = new Map<string, HostedSessionRow>();

  // `leases` is resolved per call, so wiring order does not matter; `now` is the
  // database's clock the expiry is read against.
  constructor(
    private readonly leases: () => ISessionLeaseStore = getSessionLeaseStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  get(key: string): Promise<HostedSessionRow | null> {
    const row = this.rows.get(key);
    return Promise.resolve(row === undefined ? null : structuredClone(row));
  }

  markLive(
    key: string,
    input: { owner: FeatureRunOwner | null; maxBudgetUsd: number | null },
  ): Promise<void> {
    const row = this.rowFor(key);
    row.status = 'live';
    row.maxBudgetUsd = input.maxBudgetUsd;
    if (input.owner !== null) {
      row.ownerFeature = input.owner.feature;
      row.ownerId = input.owner.id;
    }
    return Promise.resolve();
  }

  setStatus(key: string, status: HostedSessionStatus): Promise<void> {
    const row = this.rows.get(key);
    if (row !== undefined) row.status = status;
    return Promise.resolve();
  }

  setProviderSessionId(key: string, providerSessionId: string | null): Promise<void> {
    if (providerSessionId === null && !this.rows.has(key)) return Promise.resolve();
    this.rowFor(key).providerSessionId = providerSessionId;
    return Promise.resolve();
  }

  recordResult(
    key: string,
    result: { costUsd: number | null; resultSubtype: string | null },
  ): Promise<void> {
    const row = this.rowFor(key);
    row.costUsd = result.costUsd;
    row.lastResultSubtype = result.resultSubtype;
    return Promise.resolve();
  }

  parkAllLive(): Promise<HostedSessionRow[]> {
    const parked: HostedSessionRow[] = [];
    for (const row of this.rows.values()) {
      if (row.status !== 'live') continue;
      row.status = 'parked';
      parked.push(structuredClone(row));
    }
    return Promise.resolve(parked);
  }

  async writeAnchor(key: string, epoch: number, write: AnchorWrite): Promise<boolean> {
    if (!(await this.leases().isHeld(key, epoch))) return false;
    const fresh = !this.rows.has(key);
    const row = this.rowFor(key);
    if (fresh) row.status = 'live';
    applyAnchorWrite(row, write);
    row.leaseEpoch = epoch;
    return true;
  }

  async parkAbandoned(
    holder: Pick<LeaseHolder, 'driver' | 'hostname' | 'bootId'>,
  ): Promise<HostedSessionRow[]> {
    const parked: HostedSessionRow[] = [];
    for (const row of this.rows.values()) {
      if (row.status !== 'live') continue;
      const mine = row.driver === holder.driver || (holder.driver === 'api' && row.driver === null);
      if (!mine) continue;
      const lease = await this.leases().read(row.key);
      if (!isAbandonedLease(lease, holder, this.now())) continue;
      row.status = 'parked';
      parked.push(structuredClone(row));
    }
    return parked;
  }

  takeShutdownParked(driver: SessionDriver): Promise<HostedSessionRow[]> {
    const taken: HostedSessionRow[] = [];
    for (const row of this.rows.values()) {
      if (row.status !== 'parked' || row.endReason !== 'interrupted' || row.driver !== driver) {
        continue;
      }
      row.endReason = 'idle';
      taken.push(structuredClone(row));
    }
    return Promise.resolve(taken);
  }

  keysOfChangeRequest(changeRequestId: string): Promise<string[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((row) => row.changeRequestId === changeRequestId)
        .map((row) => row.key),
    );
  }

  private rowFor(key: string): HostedSessionRow {
    const existing = this.rows.get(key);
    if (existing !== undefined) return existing;
    const row = emptyHostedSessionRow(key);
    this.rows.set(key, row);
    return row;
  }
}

// Each field the write names, written; each it leaves out, kept.
function applyAnchorWrite(row: HostedSessionRow, write: AnchorWrite): void {
  if (write.owner !== undefined) {
    row.ownerFeature = write.owner?.feature ?? null;
    row.ownerId = write.owner?.id ?? null;
  }
  const { tuple, seat, baseline } = write;
  Object.assign(
    row,
    definedOnly({
      status: write.status,
      providerSessionId: write.providerSessionId,
      costUsd: write.costUsd,
      lastResultSubtype: write.lastResultSubtype,
      maxBudgetUsd: write.maxBudgetUsd,
      changeRequestId: write.changeRequestId,
      activityRecordId: write.activityRecordId,
      driver: write.driver,
      endReason: write.endReason,
    }),
  );
  if (tuple !== undefined) row.tuple = { ...tuple };
  if (seat !== undefined) row.seat = seat === null ? null : { ...seat };
  if (baseline !== undefined) row.baseline = baseline === null ? null : structuredClone(baseline);
}

function definedOnly<T extends object>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

export function emptyHostedSessionRow(key: string): HostedSessionRow {
  return {
    key,
    ownerFeature: null,
    ownerId: null,
    status: 'ended',
    providerSessionId: null,
    costUsd: null,
    lastResultSubtype: null,
    maxBudgetUsd: null,
    tuple: { agentId: null, harness: null, model: null, cwd: null, lookOnly: false },
    changeRequestId: null,
    seat: null,
    activityRecordId: null,
    driver: null,
    endReason: null,
    baseline: null,
    leaseEpoch: null,
  };
}
