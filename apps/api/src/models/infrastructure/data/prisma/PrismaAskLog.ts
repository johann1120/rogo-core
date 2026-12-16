// The ask record in Postgres: one `model_asks` row per question
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 3b).

import { Prisma, type PrismaClient } from '@prisma/client';

import type { AskHistoryRow, AskRecord, IAskLog } from '../../../core/ask/ports/AskLog.port.js';
import type { AskOutcome } from '../../../core/ask/types.js';

export class PrismaAskLog implements IAskLog {
  constructor(private readonly prisma: PrismaClient) {}

  async record(row: AskRecord): Promise<void> {
    const { schemaErrors, partsRead, executionAudit, ...rest } = row;
    await this.prisma.modelAsk.create({
      data: {
        ...rest,
        partsRead: partsRead ?? Prisma.DbNull,
        executionAudit:
          executionAudit == null
            ? Prisma.DbNull
            : (executionAudit as unknown as Prisma.InputJsonValue),
        // No schema errors is SQL NULL, not a JSON null.
        schemaErrors:
          schemaErrors === null
            ? Prisma.DbNull
            : (schemaErrors as unknown as Prisma.InputJsonValue),
      },
    });
  }

  // Bounded, and on `@@index([purpose, createdAt(sort: Desc)])`.
  async recent(purpose: string, limit: number): Promise<AskHistoryRow[]> {
    const rows = await this.prisma.modelAsk.findMany({
      where: { purpose },
      orderBy: { createdAt: 'desc' },
      take: Math.max(0, Math.floor(limit)),
      select: { outcome: true, createdAt: true },
    });
    // The column is a VARCHAR the app alone writes, one of `AskOutcome`'s words.
    return rows.map((row) => ({ outcome: row.outcome as AskOutcome, at: row.createdAt }));
  }
}
