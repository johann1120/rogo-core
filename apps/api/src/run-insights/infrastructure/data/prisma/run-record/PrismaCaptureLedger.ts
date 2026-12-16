// CaptureLedger on Postgres (_plans/cr-retro/run-analysis-service.md, 3.4): what is already
// captured, never a part's body.

import type { PrismaClient } from '@prisma/client';

import { PrismaSweepCursors } from '../../../../../shared/infrastructure/data/prisma/PrismaSweepCursors.js';

import type { AttemptCapture, CrIdentity } from '../../../../core/run-record/domain/records.js';
import type { CaptureLedger } from '../../../../core/run-record/ports/CaptureLedger.port.js';
import { captureOf, identityOf, sinceOf } from './rows.js';

export class PrismaCaptureLedger implements CaptureLedger {
  constructor(private readonly prisma: PrismaClient) {}

  async captureOf(activityRecordId: string, attemptNumber: number): Promise<AttemptCapture | null> {
    const row = await this.prisma.runRecordAttemptCapture.findUnique({
      where: { activityRecordId_attemptNumber: { activityRecordId, attemptNumber } },
    });
    return row === null ? null : captureOf(row);
  }

  async capturesOf(changeRequestId: string): Promise<AttemptCapture[]> {
    const rows = await this.prisma.runRecordAttemptCapture.findMany({
      where: { changeRequestId },
      orderBy: { capturedAt: 'asc' },
    });
    return rows.map((row) => captureOf(row));
  }

  async finalRecordOf(changeRequestId: string, generation?: number): Promise<string | null> {
    const row = await this.prisma.runRecord.findFirst({
      where: { changeRequestId, kind: 'final', ...(generation !== undefined && { generation }) },
      orderBy: { generation: 'desc' },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async recordingSince(): Promise<Date> {
    const value = await new PrismaSweepCursors(this.prisma).get(
      'run_insights.run_record_settings:recording_since',
    );
    return sinceOf(value ?? undefined);
  }

  async identityOf(changeRequestId: string): Promise<CrIdentity | null> {
    const row = await this.prisma.runRecordCrIdentity.findUnique({ where: { changeRequestId } });
    return row === null ? null : identityOf(row);
  }

  async storedDigests(digests: readonly string[]): Promise<Set<string>> {
    if (digests.length === 0) return new Set();
    const rows = await this.prisma.runRecordPart.findMany({
      where: { digest: { in: [...new Set(digests)] } },
      select: { digest: true },
    });
    return new Set(rows.map((row) => row.digest));
  }
}
