import type { PrismaClient } from '@prisma/client';

import type { IDb } from '../../../core/ports/Db.port.js';

export class PrismaDbAdapter implements IDb {
  constructor(private readonly prisma: PrismaClient) {}

  async ping(): Promise<{ ok: true; latencyMs: number }> {
    const start = Date.now();
    await this.prisma.$queryRaw`SELECT 1`;
    return { ok: true, latencyMs: Date.now() - start };
  }
}
