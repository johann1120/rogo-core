// The run audit store on Postgres (_plans/cr-retro/run-audit-service.md, 3.1, 3.2): schema
// `run_audit`. A claim is an `INSERT … ON CONFLICT DO NOTHING`, or the takeover of a stale pending
// one; the audit, its rows and the claim's `done` are one transaction. The shared lease helper
// also holds the legacy lease during expansion; sweep cursors use the shared cursor port.

import {
  Prisma,
  type PrismaClient,
  type RunAuditAttempt,
  type RunAuditAttestationRow,
  type RunAuditCheckResult,
  type RunAuditCoverageRow,
  type RunAuditDoerClaimRow,
  type RunAuditLedgerRow,
  type RunAuditNumber,
  type RunAuditObligationRow,
  type RunAuditReadyCheckRow,
  type RunAuditReviewThreadRow,
  type RunAudit as RunAuditRow,
  type RunAuditStepInRow,
} from '@prisma/client';
import type { ISweepCursors } from '../../../../../shared/core/ports/SweepCursors.port.js';
import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';
import type { AuditSeverity } from '../../../../core/run-audit/checks/index.js';
import {
  type AuditCheckStatus,
  type AuditClaim,
  inCanonicalOrder,
  type NewRunAudit,
  type NumberScope,
  type RunAudit,
} from '../../../../core/run-audit/domain.js';
import {
  type AnnounceCandidate,
  type AnnouncePosition,
  comparePositions,
  type RunAuditStore,
} from '../../../../core/run-audit/ports/RunAuditStore.port.js';
import type { RunAuditTrends } from '../../../../core/run-audit/trends.js';

// One settled audit as the re-announcement read returns it, its stamp as exact UTC text.
interface CandidateRow {
  id: string;
  record_id: string;
  change_request_id: string;
  check_set: string;
  set_version: number;
  complete: boolean;
  blocking_failed: number;
  advisory_failed: number;
  audited_at_text: string;
}

interface ClaimRow {
  record_id: string;
  check_set: string;
  set_version: number;
  state: string;
  analysis_id: string | null;
  claimed_at: Date;
  claimed_by: string;
  created_at: Date;
}

type AuditWithRows = RunAuditRow & {
  checkResults: RunAuditCheckResult[];
  numbers: RunAuditNumber[];
  ledger: RunAuditLedgerRow[];
  obligations: RunAuditObligationRow[];
  coverage: RunAuditCoverageRow[];
  reviewThreads: RunAuditReviewThreadRow[];
  attestations: RunAuditAttestationRow[];
  doerClaims: RunAuditDoerClaimRow[];
  readyChecks: RunAuditReadyCheckRow[];
  attempts: RunAuditAttempt[];
  stepIns: RunAuditStepInRow[];
};

const WITH_ROWS = {
  checkResults: true,
  numbers: true,
  ledger: true,
  obligations: true,
  coverage: true,
  reviewThreads: true,
  attestations: true,
  doerClaims: true,
  readyChecks: true,
  attempts: true,
  stepIns: true,
} as const;

const isUniqueViolation = (error: unknown): boolean =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

class LostClaim extends Error {}

function claimOf(row: ClaimRow): AuditClaim {
  return {
    recordId: row.record_id,
    checkSet: row.check_set,
    setVersion: row.set_version,
    state: row.state === 'done' ? 'done' : 'pending',
    analysisId: row.analysis_id,
    claimedAt: row.claimed_at,
    claimedBy: row.claimed_by,
    createdAt: row.created_at,
  };
}

function auditOf(row: AuditWithRows): RunAudit {
  return inCanonicalOrder({
    id: row.id,
    recordId: row.recordId,
    checkSet: row.checkSet,
    setVersion: row.setVersion,
    analysisId: row.analysisId,
    rebuild: row.rebuild,
    changeRequestId: row.changeRequestId,
    crNumber: row.crNumber,
    customerId: row.customerId,
    repositoryId: row.repositoryId,
    crStatus: row.crStatus,
    sealedAt: row.sealedAt,
    auditedAt: row.auditedAt,
    complete: row.complete,
    blockingFailed: row.blockingFailed,
    advisoryFailed: row.advisoryFailed,
    errored: row.errored,
    passed: row.passed,
    checks: row.checkResults.map((c) => ({
      checkId: c.checkId,
      status: c.status as AuditCheckStatus,
      severity: c.severity as AuditSeverity,
      error: c.error,
      metrics: (c.metrics ?? {}) as Record<string, number>,
    })),
    numbers: row.numbers.map((n) => ({
      scope: n.scope as NumberScope,
      key: n.key,
      metric: n.metric,
      value: n.value,
    })),
    ledger: row.ledger.map((l) => ({
      attemptId: l.attemptId,
      activityType: l.activityType,
      documentId: l.documentId,
      severity: l.severity,
      claimedStatus: l.claimedStatus,
      verified: l.verified,
      attestation: l.attestation,
      attestedByAttemptId: l.attestedByAttemptId,
      notDeliveredTo: l.notDeliveredTo,
    })),
    obligations: row.obligations.map(({ auditId: _auditId, ...o }) => o),
    coverage: row.coverage.map(({ auditId: _auditId, ...c }) => c),
    reviewThreads: row.reviewThreads.map(({ auditId: _auditId, ...t }) => t),
    attestations: row.attestations.map(({ auditId: _auditId, ...q }) => q),
    doerClaims: row.doerClaims.map(({ auditId: _auditId, ...c }) => c),
    readyChecks: row.readyChecks.map(({ auditId: _auditId, ...r }) => r),
    stepIns: row.stepIns.map(({ auditId: _auditId, chatMs, ...i }) => ({
      ...i,
      chatMs: chatMs === null ? null : Number(chatMs),
    })),
    attempts: row.attempts.map((a) => ({
      attemptId: a.attemptId,
      activityRecordId: a.activityRecordId,
      activityType: a.activityType,
      stepKey: a.stepKey,
      status: a.status,
      trigger: a.trigger,
      error: a.error,
      harness: a.harness,
      model: a.model,
      subscription: a.subscription,
      startedAt: a.startedAt,
      durationMs: a.durationMs === null ? null : Number(a.durationMs),
      ticketWaitMs: Number(a.ticketWaitMs),
    })),
  });
}

// The cursor port with its transaction-bound read and write (the shared Prisma cursors have both),
// so the announce position's compare-and-write runs in one transaction.
interface TxSweepCursors extends ISweepCursors {
  getIn(tx: Prisma.TransactionClient, key: string): Promise<string | null>;
  setIn(tx: Prisma.TransactionClient, key: string, value: string): Promise<void>;
}

export class PrismaRunAuditStore implements RunAuditStore {
  async trends(customerId: string, limit: number): Promise<RunAuditTrends> {
    const [refusals, parks, costs] = await Promise.all([
      this.prisma.$queryRaw<RunAuditTrends['refusals']>`
        SELECT check_id AS "checkId", code, activity_type AS "activityType", refusals, change_requests AS "changeRequests"
        FROM run_insights.v_submission_refusal_stats WHERE customer_id = ${customerId}::uuid
        ORDER BY refusals DESC, check_id, code, activity_type LIMIT ${limit}`,
      this.prisma.$queryRaw<RunAuditTrends['parks']>`
        SELECT kind, cause, parks, change_requests AS "changeRequests" FROM run_insights.v_park_stats
        WHERE customer_id = ${customerId}::uuid ORDER BY parks DESC, kind, cause LIMIT ${limit}`,
      this.prisma.$queryRaw<RunAuditTrends['costs']>`
        SELECT activity_type AS "activityType", cost_usd AS "costUsd", charged_usd AS "chargedUsd", estimated_usd AS "estimatedUsd", change_requests AS "changeRequests"
        FROM run_insights.v_step_cost_stats WHERE customer_id = ${customerId}::uuid
        ORDER BY cost_usd DESC, activity_type LIMIT ${limit}`,
    ]);
    return { source: 'sealed_audited_runs', refusals, parks, costs };
  }
  private readonly leaseKey: string;

  // `leaseKey`: the settings row the sweeper's lease lives in (a test takes its own).
  constructor(
    private readonly prisma: PrismaClient,
    private readonly leases: ISweepLeases,
    private readonly cursors: TxSweepCursors,
    options: { leaseKey?: string } = {},
  ) {
    this.leaseKey = options.leaseKey ?? 'sweep_lease';
  }

  // ── claims ──

  async claim(input: {
    recordId: string;
    checkSet: string;
    setVersion: number;
    claimedBy: string;
    staleBefore: Date;
  }): Promise<AuditClaim | null> {
    const [created] = await this.prisma.$queryRaw<ClaimRow[]>`
      INSERT INTO run_insights.claims (record_id, set_version, check_set, state, claimed_by)
      VALUES (${input.recordId}::uuid, ${input.setVersion}, ${input.checkSet}, 'pending', ${input.claimedBy})
      ON CONFLICT DO NOTHING
      RETURNING *`;
    if (created !== undefined) return claimOf(created);
    const [taken] = await this.prisma.$queryRaw<ClaimRow[]>`
      UPDATE run_insights.claims SET claimed_by = ${input.claimedBy}, claimed_at = now()
      WHERE record_id = ${input.recordId}::uuid AND set_version = ${input.setVersion}
        AND state = 'pending' AND claimed_at < ${input.staleBefore}
      RETURNING *`;
    return taken === undefined ? null : claimOf(taken);
  }

  async noteAnalysis(
    recordId: string,
    setVersion: number,
    claimedBy: string,
    analysisId: string,
  ): Promise<boolean> {
    const { count } = await this.prisma.runAuditClaim.updateMany({
      where: { recordId, setVersion, claimedBy, state: 'pending' },
      data: { analysisId },
    });
    return count > 0;
  }

  async complete(audit: NewRunAudit, claimedBy: string): Promise<RunAudit | null> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.runAuditClaim.updateMany({
          where: {
            recordId: audit.recordId,
            setVersion: audit.setVersion,
            claimedBy,
            state: 'pending',
          },
          data: { state: 'done', analysisId: audit.analysisId },
        });
        if (count === 0) throw new LostClaim();
        await tx.runAudit.create({
          data: {
            id: audit.id,
            recordId: audit.recordId,
            checkSet: audit.checkSet,
            setVersion: audit.setVersion,
            analysisId: audit.analysisId,
            rebuild: audit.rebuild,
            changeRequestId: audit.changeRequestId,
            crNumber: audit.crNumber,
            customerId: audit.customerId,
            repositoryId: audit.repositoryId,
            crStatus: audit.crStatus,
            sealedAt: audit.sealedAt,
            complete: audit.complete,
            blockingFailed: audit.blockingFailed,
            advisoryFailed: audit.advisoryFailed,
            errored: audit.errored,
            passed: audit.passed,
          },
        });
        await tx.runAuditCheckResult.createMany({
          data: audit.checks.map((c) => ({
            auditId: audit.id,
            checkId: c.checkId,
            status: c.status,
            severity: c.severity,
            error: c.error,
            metrics: c.metrics,
          })),
        });
        await tx.runAuditNumber.createMany({
          data: audit.numbers.map((n) => ({ auditId: audit.id, ...n })),
        });
        await tx.runAuditLedgerRow.createMany({
          data: audit.ledger.map((l) => ({ auditId: audit.id, ...l })),
        });
        await tx.runAuditObligationRow.createMany({
          data: audit.obligations.map((o) => ({ auditId: audit.id, ...o })),
        });
        await tx.runAuditCoverageRow.createMany({
          data: audit.coverage.map((c) => ({ auditId: audit.id, ...c })),
        });
        await tx.runAuditReviewThreadRow.createMany({
          data: audit.reviewThreads.map((t) => ({ auditId: audit.id, ...t })),
        });
        await tx.runAuditAttestationRow.createMany({
          data: audit.attestations.map((q) => ({ auditId: audit.id, ...q })),
        });
        await tx.runAuditDoerClaimRow.createMany({
          data: audit.doerClaims.map((c) => ({ auditId: audit.id, ...c })),
        });
        await tx.runAuditReadyCheckRow.createMany({
          data: audit.readyChecks.map((r) => ({ auditId: audit.id, ...r })),
        });
        await tx.runAuditStepInRow.createMany({
          data: audit.stepIns.map((i) => ({
            auditId: audit.id,
            ...i,
            chatMs: i.chatMs === null ? null : BigInt(i.chatMs),
          })),
        });
        await tx.runAuditAttempt.createMany({
          data: audit.attempts.map((a) => ({
            auditId: audit.id,
            ...a,
            durationMs: a.durationMs === null ? null : BigInt(a.durationMs),
            ticketWaitMs: BigInt(a.ticketWaitMs),
          })),
        });
      });
    } catch (error) {
      if (error instanceof LostClaim || isUniqueViolation(error)) return null;
      throw error;
    }
    const row = await this.prisma.runAudit.findUnique({
      where: { id: audit.id },
      include: WITH_ROWS,
    });
    return row === null ? null : auditOf(row);
  }

  async stalePending(
    before: Date,
    limit: number,
    setVersions: readonly number[],
  ): Promise<AuditClaim[]> {
    const rows = await this.prisma.runAuditClaim.findMany({
      where: {
        state: 'pending',
        claimedAt: { lt: before },
        setVersion: { in: [...setVersions] },
      },
      orderBy: { claimedAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => ({
      recordId: row.recordId,
      checkSet: row.checkSet,
      setVersion: row.setVersion,
      state: 'pending' as const,
      analysisId: row.analysisId,
      claimedAt: row.claimedAt,
      claimedBy: row.claimedBy,
      createdAt: row.createdAt,
    }));
  }

  async staleUnknownSets(
    before: Date,
    setVersions: readonly number[],
  ): Promise<{ count: number; setVersions: number[] }> {
    const rows = await this.prisma.runAuditClaim.groupBy({
      by: ['setVersion'],
      where: {
        state: 'pending',
        claimedAt: { lt: before },
        setVersion: { notIn: [...setVersions] },
      },
      _count: { _all: true },
      orderBy: { setVersion: 'asc' },
    });
    return {
      count: rows.reduce((sum, row) => sum + row._count._all, 0),
      setVersions: rows.map((row) => row.setVersion),
    };
  }

  async doneOf(recordIds: readonly string[], setVersion: number): Promise<Set<string>> {
    if (recordIds.length === 0) return new Set();
    const rows = await this.prisma.runAuditClaim.findMany({
      where: { recordId: { in: [...recordIds] }, setVersion, state: 'done' },
      select: { recordId: true },
    });
    return new Set(rows.map((row) => row.recordId));
  }

  // ── audits ──

  async latestOf(recordId: string): Promise<RunAudit | null> {
    const row = await this.prisma.runAudit.findFirst({
      where: { recordId },
      orderBy: [{ setVersion: 'desc' }, { auditedAt: 'desc' }],
      include: WITH_ROWS,
    });
    return row === null ? null : auditOf(row);
  }

  async latestOfChangeRequest(changeRequestId: string): Promise<RunAudit | null> {
    const row = await this.prisma.runAudit.findFirst({
      where: { changeRequestId },
      orderBy: [
        { sealedAt: { sort: 'desc', nulls: 'last' } },
        { setVersion: 'desc' },
        { auditedAt: 'desc' },
      ],
      include: WITH_ROWS,
    });
    return row === null ? null : auditOf(row);
  }

  // ── the sweeper ──

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(`run_insights.run_audit_settings:${this.leaseKey}`, holder, ttlMs);
  }

  releaseLease(holder: string): Promise<void> {
    return this.leases.release(`run_insights.run_audit_settings:${this.leaseKey}`, holder);
  }

  async sweptUntil(setVersion: number): Promise<Date | null> {
    const value = await this.cursors.get(
      `run_insights.run_audit_settings:${sweptKey(this.leaseKey, setVersion)}`,
    );
    return value === null ? null : new Date(value);
  }

  setSweptUntil(setVersion: number, until: Date): Promise<void> {
    return this.cursors.set(
      `run_insights.run_audit_settings:${sweptKey(this.leaseKey, setVersion)}`,
      until.toISOString(),
    );
  }

  // ── the re-announcement walk (CR-17) ──

  // One bounded keyset read. The stamp leaves Postgres as text with six fractional digits and the
  // comparison parses that text back to the column's type, so the position is the column's value
  // to the microsecond — it never passes through a millisecond Date. Order and comparison both
  // run on the original column.
  async announceCandidates(input: {
    after: AnnouncePosition | null;
    settledBefore: Date;
    fromSetVersion: number;
    limit: number;
  }): Promise<AnnounceCandidate[]> {
    const past =
      input.after === null
        ? Prisma.empty
        : Prisma.sql`AND (audited_at, id) > (${input.after.auditedAt}::timestamptz, ${input.after.id}::uuid)`;
    const rows = await this.prisma.$queryRaw<CandidateRow[]>`
      SELECT id::text, record_id::text, change_request_id::text, check_set, set_version, complete,
        blocking_failed, advisory_failed,
        to_char(audited_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS audited_at_text
      FROM run_insights.audits
      WHERE NOT rebuild AND set_version >= ${input.fromSetVersion}
        AND audited_at < ${input.settledBefore} ${past}
      ORDER BY audited_at, id
      LIMIT ${input.limit}`;
    return rows.map((row) => ({
      id: row.id,
      recordId: row.record_id,
      changeRequestId: row.change_request_id,
      checkSet: row.check_set,
      setVersion: row.set_version,
      complete: row.complete,
      blockingFailed: row.blocking_failed,
      advisoryFailed: row.advisory_failed,
      position: { auditedAt: row.audited_at_text, id: row.id },
    }));
  }

  async announcedThrough(): Promise<AnnouncePosition | null> {
    const value = await this.cursors.get(
      `run_insights.run_audit_settings:${announcedKey(this.leaseKey)}`,
    );
    return value === null ? null : positionOf(value);
  }

  // Forward only, atomically: the compare and the write are one transaction under a lock on the
  // cursor's key, so a pass that outlived its lease waits for the newer write, then finds the later
  // position stored and leaves it. The cursor port's own write keeps the legacy row in step.
  async setAnnouncedThrough(position: AnnouncePosition): Promise<void> {
    const key = `run_insights.run_audit_settings:${announcedKey(this.leaseKey)}`;
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      const value = await this.cursors.getIn(tx, key);
      const stored = value === null ? null : positionOf(value);
      if (stored !== null && comparePositions(position, stored) <= 0) return;
      await this.cursors.setIn(tx, key, `${position.auditedAt}|${position.id}`);
    });
  }
}

// The walk's position beside the lease, as `<audited_at text>|<audit id>`.
function announcedKey(leaseKey: string): string {
  return `${leaseKey}:announced_through`;
}

function positionOf(value: string): AnnouncePosition | null {
  const split = value.lastIndexOf('|');
  if (split === -1) return null;
  return { auditedAt: value.slice(0, split), id: value.slice(split + 1) };
}

// Beside its lease: a test's own lease key keeps its own cursor too.
function sweptKey(leaseKey: string, setVersion: number): string {
  return `${leaseKey}:swept_until@${String(setVersion)}`;
}
