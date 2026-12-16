import { Prisma, type PrismaClient } from '@prisma/client';

import { getLogger } from '../../../../logger.js';
import type { ISweepLeases } from '../../../core/ports/SweepLeases.port.js';
import { type LegacySweepTarget, legacySweepTarget } from './sweep-legacy.js';

export class PrismaSweepLeases implements ISweepLeases {
  constructor(private readonly prisma: PrismaClient) {}

  acquire(key: string, holder: string, ttlMs: number): Promise<boolean> {
    return this.prisma.$transaction((tx) => this.acquireIn(tx, key, holder, ttlMs));
  }

  release(key: string, holder: string): Promise<void> {
    return this.prisma.$transaction((tx) => this.releaseIn(tx, key, holder));
  }

  acquireIn(
    tx: Prisma.TransactionClient,
    key: string,
    holder: string,
    ttlMs: number,
  ): Promise<boolean> {
    return acquireSweepLeaseIn(tx, key, holder, ttlMs);
  }

  releaseIn(tx: Prisma.TransactionClient, key: string, holder: string): Promise<void> {
    return releaseSweepLeaseIn(tx, key, holder);
  }
}

// The caller may already own a transaction. A savepoint keeps false non-mutating without
// aborting that transaction, so a failed second claim cannot strand the first lease.
// Calls inside one supplied transaction are sequential (the savepoint name is deliberately fixed).
export async function acquireSweepLeaseIn(
  tx: Prisma.TransactionClient,
  key: string,
  holder: string,
  ttlMs: number,
): Promise<boolean> {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0)
    throw new RangeError('Sweep lease TTL must be positive and finite');
  const target = legacySweepTarget(key);
  const until = new Date(Date.now() + ttlMs);
  if (target === null) return acquireSharedIn(tx, key, holder, until);
  await tx.$executeRaw`SAVEPOINT rogo_sweep_lease_acquire`;
  try {
    const legacy = await acquireLegacyIn(tx, target, holder, until);
    const acquired = legacy && (await acquireSharedIn(tx, key, holder, until));
    if (!acquired) await tx.$executeRaw`ROLLBACK TO SAVEPOINT rogo_sweep_lease_acquire`;
    await tx.$executeRaw`RELEASE SAVEPOINT rogo_sweep_lease_acquire`;
    return acquired;
  } catch (error) {
    // A failed rollback/release must not replace the original database error.
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT rogo_sweep_lease_acquire`.catch(
      savepointFailed('rollback'),
    );
    await tx.$executeRaw`RELEASE SAVEPOINT rogo_sweep_lease_acquire`.catch(
      savepointFailed('release'),
    );
    throw error;
  }
}

// A savepoint step that failed after the acquire did: noted at debug, the original error is
// what is rethrown.
function savepointFailed(step: 'rollback' | 'release'): (error: unknown) => null {
  return (error: unknown) => {
    getLogger().debug({ err: error, step }, 'sweep_lease.savepoint.failed');
    return null;
  };
}

async function acquireSharedIn(
  tx: Prisma.TransactionClient,
  key: string,
  holder: string,
  until: Date,
): Promise<boolean> {
  const rows = await tx.$queryRaw<{ key: string }[]>`
    INSERT INTO shared.sweep_leases (key, holder, until) VALUES (${key}, ${holder}, ${until})
    ON CONFLICT (key) DO UPDATE SET holder = EXCLUDED.holder, until = EXCLUDED.until
      WHERE shared.sweep_leases.until < now() OR shared.sweep_leases.holder = EXCLUDED.holder
    RETURNING key`;
  return rows.length > 0;
}

async function acquireLegacyIn(
  tx: Prisma.TransactionClient,
  target: LegacySweepTarget,
  holder: string,
  until: Date,
): Promise<boolean> {
  if (target.settings) {
    const value = `${holder}|${until.toISOString()}`;
    const rows = await tx.$queryRaw<{ key: string }[]>(Prisma.sql`
      INSERT INTO ${target.table} AS legacy (key, value) VALUES (${target.key}, ${value})
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
        WHERE split_part(legacy.value, '|', 2)::timestamptz < now()
           OR split_part(legacy.value, '|', 1) = ${holder}
      RETURNING key`);
    return rows.length > 0;
  }
  const rows = await tx.$queryRaw<{ key: string }[]>(Prisma.sql`
    INSERT INTO ${target.table} AS legacy (key, holder, until) VALUES (${target.key}, ${holder}, ${until})
    ON CONFLICT (key) DO UPDATE SET holder = EXCLUDED.holder, until = EXCLUDED.until
      WHERE legacy.until < now() OR legacy.holder = EXCLUDED.holder
    RETURNING key`);
  return rows.length > 0;
}

export async function releaseSweepLeaseIn(
  tx: Prisma.TransactionClient,
  key: string,
  holder: string,
): Promise<void> {
  const target = legacySweepTarget(key);
  if (target !== null) {
    await (target.settings
      ? tx.$executeRaw(Prisma.sql`
        UPDATE ${target.table} SET value = ${`${holder}|1970-01-01T00:00:00.000Z`}
        WHERE key = ${target.key} AND split_part(value, '|', 1) = ${holder}`)
      : tx.$executeRaw(Prisma.sql`
        UPDATE ${target.table} SET until = to_timestamp(0) WHERE key = ${target.key} AND holder = ${holder}`));
  }
  await tx.$executeRaw`UPDATE shared.sweep_leases SET until = to_timestamp(0)
    WHERE key = ${key} AND holder = ${holder}`;
}
