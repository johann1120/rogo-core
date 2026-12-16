// RunRecordPurge on Postgres (_plans/cr-retro/run-analysis-service.md, 3.2): the database's own
// `run_insights.purge()`, which logs the purge and nulls the body in one transaction.

import type { PrismaClient } from '@prisma/client';

import type { RunRecordPurge } from '../../../../core/run-record/ports/RunRecordPurge.port.js';

export class PrismaRunRecordPurge implements RunRecordPurge {
  constructor(private readonly prisma: PrismaClient) {}

  async purge(digest: string, purgedBy: string, reason: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ ok: boolean }[]>`
      SELECT run_insights.purge(${digest}, ${purgedBy}, ${reason}) AS ok`;
    return rows.at(0)?.ok === true;
  }
}
