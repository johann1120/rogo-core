// The outbox's export entries in Postgres (_plans/one-cr-store.md, 9.1): rows of
// `change_requests.cr_outbox` with no version, operation id `export:<revision id>` and the attempt
// that wrote the revision. Put there by the revision's own transaction (`enqueueExportIn`), read by
// the exporter per attempt, marked `exported_at` once the commit carrying them landed.

import type { Prisma, PrismaClient } from '@prisma/client';

import {
  type CrExport,
  type CrExportEntry,
  crExportEntrySchema,
  exportOpId,
} from '../../../core/domain/cr-store/export.js';
import type { ICrOutbox } from '../../../core/ports/CrStore.port.js';

type Tx = Prisma.TransactionClient;

// The revision's entry, in the caller's transaction (the revision's own): once per revision — a
// retried save finds its operation id and enqueues nothing.
export async function enqueueExportIn(
  tx: Tx,
  crId: string,
  entry: CrExportEntry,
  at: Date,
): Promise<void> {
  const parsed = crExportEntrySchema.parse(entry);
  await tx.crOutbox.upsert({
    where: { crId_opId: { crId, opId: exportOpId(parsed.revisionId) } },
    create: {
      crId,
      version: null,
      opId: exportOpId(parsed.revisionId),
      change: parsed,
      at,
      activityRecordId: parsed.activityRecordId,
    },
    update: {},
  });
}

export class PrismaCrOutbox implements ICrOutbox {
  constructor(private readonly prisma: PrismaClient) {}

  async exports(
    crId: string,
    filter: { readonly activityRecordId: string | null; readonly pending?: boolean },
  ): Promise<CrExport[]> {
    const rows = await this.prisma.crOutbox.findMany({
      where: {
        crId,
        version: null,
        opId: { startsWith: 'export:' },
        activityRecordId: filter.activityRecordId,
        ...(filter.pending === true && { exportedAt: null }),
      },
      orderBy: [{ at: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      crId: row.crId,
      entry: crExportEntrySchema.parse(row.change),
      at: row.at,
      exportedAt: row.exportedAt,
    }));
  }

  async acknowledge(crId: string, ids: readonly string[], at: Date): Promise<number> {
    if (ids.length === 0) return 0;
    const { count } = await this.prisma.crOutbox.updateMany({
      where: { crId, id: { in: [...ids] }, version: null, exportedAt: null },
      data: { exportedAt: at },
    });
    return count;
  }
}
