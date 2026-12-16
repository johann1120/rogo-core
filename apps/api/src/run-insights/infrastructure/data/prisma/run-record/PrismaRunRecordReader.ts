// RunRecordReader on Postgres (_plans/cr-retro/run-analysis-service.md, 3.4). Imported only by
// the Run Analysis Service's wiring (rule.run-record-read-only-by-analysis).

import type { PrismaClient } from '@prisma/client';

import type { StoredPart } from '../../../../core/run-record/domain/part.js';
import type { StoredRecord } from '../../../../core/run-record/domain/records.js';
import type { RunRecordReader } from '../../../../core/run-record/ports/RunRecordReader.port.js';
import { partOf, recordOf } from './rows.js';

export class PrismaRunRecordReader implements RunRecordReader {
  constructor(private readonly prisma: PrismaClient) {}

  async record(recordId: string): Promise<StoredRecord | null> {
    const row = await this.prisma.runRecord.findUnique({ where: { id: recordId } });
    return row === null ? null : recordOf(row);
  }

  async part(digest: string): Promise<StoredPart | null> {
    const row = await this.prisma.runRecordPart.findUnique({ where: { digest } });
    return row === null ? null : partOf(row);
  }

  async parts(digests: readonly string[]): Promise<StoredPart[]> {
    if (digests.length === 0) return [];
    const rows = await this.prisma.runRecordPart.findMany({
      where: { digest: { in: [...new Set(digests)] } },
    });
    return rows.map((row) => partOf(row));
  }
}
