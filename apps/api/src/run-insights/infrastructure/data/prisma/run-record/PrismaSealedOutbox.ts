// SealedOutbox on Postgres (_plans/cr-retro/run-analysis-service.md, 4.7).

import type { PrismaClient } from '@prisma/client';

import type {
  SealedNotice,
  SealedOutbox,
} from '../../../../core/run-record/ports/SealedOutbox.port.js';

export class PrismaSealedOutbox implements SealedOutbox {
  constructor(private readonly prisma: PrismaClient) {}

  async undelivered(limit: number): Promise<SealedNotice[]> {
    const rows = await this.prisma.runRecordSealedOutbox.findMany({
      where: { deliveredAt: null },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
    return rows.map((row) => ({
      recordId: row.recordId,
      changeRequestId: row.changeRequestId,
      createdAt: row.createdAt,
    }));
  }

  async markDelivered(recordId: string): Promise<void> {
    await this.prisma.runRecordSealedOutbox.updateMany({
      where: { recordId, deliveredAt: null },
      data: { deliveredAt: new Date() },
    });
  }
}
