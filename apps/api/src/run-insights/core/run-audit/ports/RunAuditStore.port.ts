// The Run Audit Service's store (_plans/cr-retro/run-audit-service.md, 3.1, 3.2): schema
// `run_audit`, held to one contract by its fake and its Prisma adapter
// (test/port-contracts/RunAuditStore.contract.ts). A claim comes first, so two triggers make one
// analysis and one audit; the audit and its rows are written with the claim marked done, at once.

import type { AuditClaim, NewRunAudit, RunAudit } from '../domain.js';
import type { RunAuditTrends } from '../trends.js';

// Where the sweeper's re-announcement walk stands (CR-17): an audit's `audited_at` exactly as the
// column holds it — UTC text with six fractional digits, `2026-11-05T10:00:00.123456Z`, never a
// millisecond Date — and its id. Positions order as (auditedAt, id): the fixed-width text sorts
// as time, the lowercase uuid text as Postgres orders uuids.
export interface AnnouncePosition {
  auditedAt: string;
  id: string;
}

// A settled audit the walk re-announces: what its `cr.run_audit.audited` event carries, and its
// position.
export interface AnnounceCandidate {
  id: string;
  recordId: string;
  changeRequestId: string;
  checkSet: string;
  setVersion: number;
  complete: boolean;
  blockingFailed: number;
  advisoryFailed: number;
  position: AnnouncePosition;
}

// (auditedAt, id) order of two positions: negative when `a` is first.
export function comparePositions(a: AnnouncePosition, b: AnnouncePosition): number {
  if (a.auditedAt !== b.auditedAt) return a.auditedAt < b.auditedAt ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

export interface RunAuditStore {
  trends(customerId: string, limit: number): Promise<RunAuditTrends>;
  // ── claims ──
  // Takes the claim on a record under a set version: a new one, or a pending one whose last
  // claim was before `staleBefore` (a takeover keeps its analysis id). Null when another caller
  // holds it or it is done.
  claim(input: {
    recordId: string;
    checkSet: string;
    setVersion: number;
    claimedBy: string;
    staleBefore: Date;
  }): Promise<AuditClaim | null>;
  // Writes the analysis on a claim this caller holds; false when it no longer holds it.
  noteAnalysis(
    recordId: string,
    setVersion: number,
    claimedBy: string,
    analysisId: string,
  ): Promise<boolean>;
  // Writes the audit and its rows and marks the claim done, at once. Null, with nothing written,
  // when the caller no longer holds a pending claim on it.
  complete(audit: NewRunAudit, claimedBy: string): Promise<RunAudit | null>;
  // Pending claims of these set versions last claimed before `before`, oldest first. A claim of a
  // set version the caller does not run is never returned, so it spends none of its budget.
  stalePending(before: Date, limit: number, setVersions: readonly number[]): Promise<AuditClaim[]>;
  // Pending claims last claimed before `before` of any other set version, for the warning
  // that a rollback left them behind (CR-17).
  staleUnknownSets(
    before: Date,
    setVersions: readonly number[],
  ): Promise<{ count: number; setVersions: number[] }>;
  // Of these records, the ones with a done claim under the set version.
  doneOf(recordIds: readonly string[], setVersion: number): Promise<Set<string>>;

  // ── audits ──
  // A record's audit with the highest set version.
  latestOf(recordId: string): Promise<RunAudit | null>;
  // A change request's audit with the highest set version, of its newest audited record (the one
  // sealed last).
  latestOfChangeRequest(changeRequestId: string): Promise<RunAudit | null>;

  // ── the sweeper ──
  // One sweeper pass at a time across processes; a lease that expires frees itself.
  takeLease(holder: string, ttlMs: number): Promise<boolean>;
  releaseLease(holder: string): Promise<void>;
  // How far the sweeper walked under a set version: every final record sealed before it has a
  // done claim. Null before its first pass.
  sweptUntil(setVersion: number): Promise<Date | null>;
  setSweptUntil(setVersion: number, until: Date): Promise<void>;

  // ── the re-announcement walk (CR-17) ──
  // Audits not written by a rebuild, of set version ≥ `fromSetVersion`, audited before
  // `settledBefore` and after `after` (from the first when null), in (auditedAt, id) order, at
  // most `limit`. Positions are compared on the column's exact value, never a rounded copy.
  announceCandidates(input: {
    after: AnnouncePosition | null;
    settledBefore: Date;
    fromSetVersion: number;
    limit: number;
  }): Promise<AnnounceCandidate[]>;
  // How far the walk has re-announced; null before its first step.
  announcedThrough(): Promise<AnnouncePosition | null>;
  // Moves the walk's position forward: the later of the stored and the given one is kept, so a
  // late pass never moves it back.
  setAnnouncedThrough(position: AnnouncePosition): Promise<void>;
}
