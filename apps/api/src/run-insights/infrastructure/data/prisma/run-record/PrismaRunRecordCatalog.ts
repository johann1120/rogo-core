// RunRecordCatalog on Postgres (_plans/cr-retro/run-analysis-service.md, 3.4). Imported only by
// the Run Analysis Service's wiring (rule.run-record-read-only-by-analysis).

import type { PrismaClient } from '@prisma/client';

import type { RecordSummary } from '../../../../core/run-record/domain/records.js';
import {
  CATALOG_PAGE_MAX,
  type RecordFilter,
  type RunRecordCatalog,
  type SealOrderFrom,
} from '../../../../core/run-record/ports/RunRecordCatalog.port.js';
import { SUMMARY_SELECT, summaryOf } from './rows.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class PrismaRunRecordCatalog implements RunRecordCatalog {
  constructor(private readonly prisma: PrismaClient) {}

  async finalOf(changeRequestId: string): Promise<RecordSummary | null> {
    const row = await this.prisma.runRecord.findFirst({
      where: { changeRequestId, kind: 'final' },
      orderBy: { generation: 'desc' },
      select: SUMMARY_SELECT,
    });
    return row === null ? null : summaryOf(row);
  }

  async latestSnapshotOf(changeRequestId: string): Promise<RecordSummary | null> {
    const row = await this.prisma.runRecord.findFirst({
      where: { changeRequestId, kind: 'snapshot' },
      orderBy: [{ generation: 'desc' }, { asOf: 'desc' }],
      select: SUMMARY_SELECT,
    });
    return row === null ? null : summaryOf(row);
  }

  async find(filter: RecordFilter): Promise<RecordSummary[]> {
    const rows = await this.prisma.runRecord.findMany({
      where: {
        ...(filter.customerId !== undefined && { customerId: filter.customerId }),
        ...(filter.repositoryId !== undefined && { repositoryId: filter.repositoryId }),
        ...(filter.changeRequestId !== undefined && { changeRequestId: filter.changeRequestId }),
        ...(filter.kind !== undefined && { kind: filter.kind }),
        ...(filter.since !== undefined && { createdAt: { gte: filter.since } }),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(filter.limit ?? 50, 1), 500),
      select: SUMMARY_SELECT,
    });
    return rows.map((row) => summaryOf(row));
  }

  // Seal order is (created_at, id), compared in the database at its own precision: a cursor
  // carried through a JS Date would lose the microseconds and read a record twice.
  async finalsInSealOrder(from: SealOrderFrom, limit: number): Promise<RecordSummary[]> {
    const take = Math.min(Math.max(limit, 1), CATALOG_PAGE_MAX);
    const ids = await this.sealOrderIds(from, take);
    if (ids.length === 0) return [];
    const rows = await this.prisma.runRecord.findMany({
      where: { id: { in: ids } },
      select: SUMMARY_SELECT,
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    return ids.flatMap((id) => {
      const row = byId.get(id);
      return row === undefined ? [] : [summaryOf(row)];
    });
  }

  private async sealOrderIds(from: SealOrderFrom, take: number): Promise<string[]> {
    if ('after' in from) {
      if (!UUID.test(from.after)) return [];
      const rows = await this.prisma.$queryRaw<{ id: string }[]>`
        SELECT r.id FROM run_insights.records r
        JOIN run_insights.records a ON a.id = ${from.after}::uuid
        WHERE r.kind = 'final' AND (r.created_at, r.id) > (a.created_at, a.id)
        ORDER BY r.created_at ASC, r.id ASC
        LIMIT ${take}`;
      return rows.map((row) => row.id);
    }
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM run_insights.records
      WHERE kind = 'final' AND created_at >= ${from.since}
      ORDER BY created_at ASC, id ASC
      LIMIT ${take}`;
    return rows.map((row) => row.id);
  }
}
