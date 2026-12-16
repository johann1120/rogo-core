// Finding run records (_plans/cr-retro/run-analysis-service.md, 3.3). Imported only by the Run
// Analysis Service (rule.run-record-read-only-by-analysis).

import type { RecordKind } from '../domain/manifest.js';
import type { RecordSummary } from '../domain/records.js';

export interface RecordFilter {
  customerId?: string;
  repositoryId?: string;
  changeRequestId?: string;
  kind?: RecordKind;
  // Records made at or after this moment.
  since?: Date;
  // Newest first; at most this many (default 50, at most 500).
  limit?: number;
}

// The most records one call returns.
export const CATALOG_PAGE_MAX = 500;

// Where a walk over final records in seal order starts — a moment — or the record a previous
// page ended on, to continue just after it.
export type SealOrderFrom = { since: Date } | { after: string };

export interface RunRecordCatalog {
  // The CR's latest final record: its highest generation's (_plans/one-redo-always-available.md
  // 1.8). Earlier ones are found with `find({ changeRequestId, kind: 'final' })`.
  finalOf(changeRequestId: string): Promise<RecordSummary | null>;
  latestSnapshotOf(changeRequestId: string): Promise<RecordSummary | null>;
  find(filter: RecordFilter): Promise<RecordSummary[]>;
  // Final records in seal order — the order they were stored, oldest first — made at or after
  // `since`, or stored after the record `after` names; at most `limit` (1 to CATALOG_PAGE_MAX).
  // A walk passes each page's last id as the next `after` (_plans/cr-retro/run-audit-service.md,
  // 2.0). An `after` that names no record gives an empty page. A record stored by a transaction
  // that committed after a page was read, at an earlier moment, is found by the next walk.
  finalsInSealOrder(from: SealOrderFrom, limit: number): Promise<RecordSummary[]>;
}
