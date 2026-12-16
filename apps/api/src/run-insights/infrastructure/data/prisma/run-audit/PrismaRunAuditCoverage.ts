// The coverage gauge's reads on Postgres (design-review-convergence 7.10): the latest audits'
// coverage facts and, per producer and obligation, the final records' answers and disputes — the
// same run-audit views (`run_insights`) Grafana's *Coverage* dashboard reads, for `pnpm documents:coverage`.

import type { PrismaClient } from '@prisma/client';

import type { CoverageInput, ObligationStats } from '../../../../core/run-audit/coverage-report.js';

export interface CoverageScope {
  // Null: every repository.
  repositoryId: string | null;
  since: Date;
}

interface CoverageRow {
  change_request_id: string;
  cr_number: number;
  kind: string;
  key: string;
  activity_type: string | null;
  area: string | null;
  concern: string | null;
  weight: string | null;
  detail: string | null;
  uncovered: boolean | null;
}

interface StatsRow {
  producer: string;
  obligation_id: string;
  document_id: string;
  level: string | null;
  runs: number;
  not_applicable: number;
  disputes: number;
  resolved: number;
  disputed_at_seal: number;
}

export class PrismaRunAuditCoverage {
  constructor(private readonly prisma: PrismaClient) {}

  async coverage(scope: CoverageScope): Promise<CoverageInput[]> {
    const rows = await this.prisma.$queryRaw<CoverageRow[]>`
      SELECT change_request_id::text, cr_number, kind, key, activity_type, area, concern, weight,
             detail, uncovered
      FROM run_insights.v_coverage
      WHERE (${scope.repositoryId}::uuid IS NULL OR repository_id = ${scope.repositoryId}::uuid)
        AND coalesce(sealed_at, 'epoch'::timestamptz) >= ${scope.since}
      ORDER BY cr_number, kind, key`;
    return rows.map((row) => ({
      changeRequestId: row.change_request_id,
      crNumber: row.cr_number,
      kind: row.kind,
      key: row.key,
      activityType: row.activity_type,
      area: row.area,
      concern: row.concern,
      weight: row.weight,
      detail: row.detail,
      uncovered: row.uncovered,
    }));
  }

  // `v_obligation_stats`, narrowed to the runs sealed since `since`.
  async stats(scope: CoverageScope): Promise<ObligationStats[]> {
    const rows = await this.prisma.$queryRaw<StatsRow[]>`
      SELECT producer, obligation_id, document_id, max(level) AS level,
             count(DISTINCT audit_id)::int AS runs,
             (count(*) FILTER (WHERE answer = 'not_applicable'))::int AS not_applicable,
             coalesce(sum(disputes), 0)::int AS disputes,
             (count(*) FILTER (WHERE resolved))::int AS resolved,
             (count(*) FILTER (WHERE standing = 'disputed'))::int AS disputed_at_seal
      FROM run_insights.v_obligation_ledger
      WHERE role = 'doer' AND final
        AND (${scope.repositoryId}::uuid IS NULL OR repository_id = ${scope.repositoryId}::uuid)
        AND coalesce(sealed_at, 'epoch'::timestamptz) >= ${scope.since}
      GROUP BY producer, obligation_id, document_id
      ORDER BY obligation_id, producer`;
    return rows.map((row) => ({
      producer: row.producer,
      obligationId: row.obligation_id,
      documentId: row.document_id,
      level: row.level,
      runs: row.runs,
      notApplicable: row.not_applicable,
      disputes: row.disputes,
      resolved: row.resolved,
      disputedAtSeal: row.disputed_at_seal,
    }));
  }

  /** A repository's id from its id or its name; null when none, or more than one, has the name. */
  async repositoryIdOf(nameOrId: string): Promise<string | null> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(nameOrId);
    const rows = await this.prisma.repository.findMany({
      where: isUuid ? { id: nameOrId } : { name: nameOrId },
      select: { id: true },
      take: 2,
    });
    return rows.length === 1 ? (rows[0]?.id ?? null) : null;
  }
}
