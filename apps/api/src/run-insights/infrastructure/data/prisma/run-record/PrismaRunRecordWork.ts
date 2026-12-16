// RunRecordWork on Postgres (_plans/cr-retro/run-analysis-service.md, 4.5): what the sweeper has
// left to do, from change-requests and run-insights together. Only change requests started at or after
// `recording_since` count (operator decision, 2026-10-04: only new CRs). The queries that reach the
// CR tables are the CR store's adapter's (one-cr-store 10.1).

import type { PrismaClient } from '@prisma/client';

import { captureReadyAttemptsIn } from '../../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreAttempts.js';
import { runsToSealIn } from '../../../../../change-requests/infrastructure/data/prisma/PrismaCrStoreRuns.js';
import type {
  PendingAttempt,
  RunRecordWork,
} from '../../../../core/run-record/ports/RunRecordWork.port.js';

export class PrismaRunRecordWork implements RunRecordWork {
  constructor(private readonly prisma: PrismaClient) {}

  async pendingAttempts(limit: number): Promise<PendingAttempt[]> {
    const rows = await captureReadyAttemptsIn(this.prisma, limit);
    return rows.map((row) => ({
      activityRecordId: row.id,
      attemptNumber: row.attempt_number,
      changeRequestId: row.change_request_id,
    }));
  }

  // A CR's current run ended (its state's lifecycle is terminal; without a state record, or the
  // row ended after the state's last write, the row's status — `PrismaRunSources.runEndOf`) with
  // no final record of its generation (_plans/one-redo-always-available.md 1.8). A deleted CR's
  // runs are unknown: it is pending while it has no final record at all.
  async pendingSeals(limit: number): Promise<string[]> {
    return await runsToSealIn(this.prisma, limit);
  }

  async pendingIdentities(limit: number): Promise<string[]> {
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT cr.id FROM change_requests.change_requests cr
      JOIN shared.sweep_cursors recording ON recording.key = 'run_insights.run_record_settings:recording_since'
      WHERE cr.started_at >= recording.value::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM run_insights.cr_identities i WHERE i.change_request_id = cr.id)
      ORDER BY cr.started_at ASC
      LIMIT ${limit}`;
    return rows.map((row) => row.id);
  }
}
