import { Prisma, type PrismaClient } from '@prisma/client';

import type { ISweepCursors } from '../../../core/ports/SweepCursors.port.js';
import { legacySweepTarget } from './sweep-legacy.js';

export class PrismaSweepCursors implements ISweepCursors {
  constructor(private readonly prisma: PrismaClient) {}

  get(key: string): Promise<string | null> {
    return this.getIn(this.prisma, key);
  }

  async getIn(tx: Prisma.TransactionClient, key: string): Promise<string | null> {
    const [row] = await tx.$queryRaw<
      { value: string }[]
    >`SELECT value FROM shared.sweep_cursors WHERE key = ${key}`;
    return row?.value ?? null;
  }

  set(key: string, value: string): Promise<void> {
    return this.prisma.$transaction((tx) => this.setIn(tx, key, value));
  }

  async setIn(tx: Prisma.TransactionClient, key: string, value: string): Promise<void> {
    const target = legacySweepTarget(key, true);
    // The old-row synchronization trigger writes shared next. Keep this order in both paths.
    if (target !== null)
      await tx.$executeRaw(Prisma.sql`
      INSERT INTO ${target.table} (key, value) VALUES (${target.key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`);
    await tx.$executeRaw`INSERT INTO shared.sweep_cursors (key, value) VALUES (${key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
  }
}
