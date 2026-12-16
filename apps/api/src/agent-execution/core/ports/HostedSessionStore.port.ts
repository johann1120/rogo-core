// What resuming a hosted session needs, kept per session key
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4b). The host
// keeps a row for every session it holds, a CR ticket's included: a feature's
// session has no ticket or activity record to keep its resume anchor on.
//
// The row outlives the process. After a restart it is what says which
// sessions were live (they are parked now, and their owners are told) and
// what each one resumes from.

import type { FeatureRunOwner } from '../../../change-requests/core/domain/run-owner.js';
import type {
  SessionBaseline,
  SessionEndReason,
  SessionSeat,
  SessionTuple,
} from '../domain/session-anchor.js';
import type { LeaseHolder, SessionDriver } from '../domain/session-lease.js';

// live: a process holds it. parked: none does, and it resumes on the next
// open. ended: its owner closed it; a later open still resumes the transcript
// when the provider's id is kept.
export const HOSTED_SESSION_STATUSES = ['live', 'parked', 'ended'] as const;
export type HostedSessionStatus = (typeof HOSTED_SESSION_STATUSES)[number];

export function isHostedSessionStatus(value: string): value is HostedSessionStatus {
  return (HOSTED_SESSION_STATUSES as readonly string[]).includes(value);
}

export interface HostedSessionRow {
  key: string;
  // Null for a CR ticket's session: the ticket is its owner.
  ownerFeature: string | null;
  ownerId: string | null;
  status: HostedSessionStatus;
  providerSessionId: string | null;
  // What the provider last reported the session had spent, cumulative across
  // a resumed transcript, and the subtype of the result it reported it with.
  // A session that ended on its budget cap resumes with the cap raised by it.
  costUsd: number | null;
  lastResultSubtype: string | null;
  // The cap the session was last opened with, after any raise.
  maxBudgetUsd: number | null;
  // The resume anchor (_plans/mvp-rework/01-session-resume.md, Decision 2): the tuple it ran on
  // (all null on a row from before it), a step's seat and change request, the last drive's
  // record and driver, how that drive ended, its reporting baseline, and the lease epoch of the
  // last fenced write.
  tuple: SessionTuple;
  changeRequestId: string | null;
  seat: SessionSeat | null;
  activityRecordId: string | null;
  driver: SessionDriver | null;
  endReason: SessionEndReason | null;
  baseline: SessionBaseline | null;
  leaseEpoch: number | null;
}

// A lease-guarded write of the anchor: each field given is written (`null` clears it), each left
// out is kept. A key with no row gets one (status `live` unless the write says otherwise).
export interface AnchorWrite {
  status?: HostedSessionStatus;
  owner?: FeatureRunOwner | null;
  providerSessionId?: string | null;
  costUsd?: number | null;
  lastResultSubtype?: string | null;
  maxBudgetUsd?: number | null;
  tuple?: SessionTuple;
  changeRequestId?: string | null;
  seat?: SessionSeat | null;
  activityRecordId?: string | null;
  driver?: SessionDriver | null;
  endReason?: SessionEndReason | null;
  baseline?: SessionBaseline | null;
}

export interface IHostedSessionStore {
  get(key: string): Promise<HostedSessionRow | null>;
  // The session is open in this process. Creates the row on first open.
  markLive(
    key: string,
    input: { owner: FeatureRunOwner | null; maxBudgetUsd: number | null },
  ): Promise<void>;
  setStatus(key: string, status: HostedSessionStatus): Promise<void>;
  // The provider's own id for the transcript, or null to forget it (a cancel:
  // the next open starts over).
  setProviderSessionId(key: string, providerSessionId: string | null): Promise<void>;
  // A terminal result: what the provider said it spent, and how it ended.
  recordResult(
    key: string,
    result: { costUsd: number | null; resultSubtype: string | null },
  ): Promise<void>;
  // After a restart: every row still `live` is parked, and returned. Superseded by
  // `parkAbandoned` once boot recovery is holder-aware (01 step 6); kept until then.
  parkAllLive(): Promise<HostedSessionRow[]>;

  // The anchor write, FENCED by the session lease (Decision 1): it lands only while `epoch`
  // holds `key`'s lease, unreleased and unexpired — creating the row when it is missing. False
  // when it was fenced (nothing written; the caller logs `session.write_fenced`).
  writeAnchor(key: string, epoch: number, write: AnchorWrite): Promise<boolean>;
  // Boot recovery (Decision 7): parks every `live` row this driver drove (the api also the rows
  // no driver is named on: rows from before 01) whose lease no live holder holds — no lease,
  // released, expired, or held by this host's same driver under an older boot — and returns
  // them. A row another live holder holds (another worker, another host) is left alone. Taking
  // over each returned row's lease (the settle check, the fork rule) is the caller's.
  parkAbandoned(
    holder: Pick<LeaseHolder, 'driver' | 'hostname' | 'bootId'>,
  ): Promise<HostedSessionRow[]>;
  // Boot recovery's other half: the rows this driver PARKED as it shut down (status `parked`,
  // end reason `interrupted`), returned once — their end reason moves to `idle` in the same
  // statement, so a later boot does not tell their owners again.
  takeShutdownParked(driver: SessionDriver): Promise<HostedSessionRow[]>;
  // Every session key anchored on a change request (its headless steps' keys): what a Redo
  // clears before the CR runs again.
  keysOfChangeRequest(changeRequestId: string): Promise<string[]>;
}

let _impl: IHostedSessionStore | undefined;

export function registerHostedSessionStore(impl: IHostedSessionStore): void {
  _impl = impl;
}

// Undefined when none is wired: the host then keeps its rows in memory, which
// is what a unit test of a session wants and all a process with no database has.
export function findHostedSessionStore(): IHostedSessionStore | undefined {
  return _impl;
}

export function resetHostedSessionStore(): void {
  _impl = undefined;
}
