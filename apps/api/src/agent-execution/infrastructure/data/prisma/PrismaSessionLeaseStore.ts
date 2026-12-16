// The session lease in `agent_execution.session_leases` (_plans/mvp-rework/01-session-resume.md,
// Decision 1). Each operation is ONE statement on the database's clock (`now()`), so two drivers
// racing — the api and a worker, or two workers — cannot both win, and no process clock is ever
// compared with another:
//
//   - acquire: insert, or take over a row that is released or expired, epoch + 1; `RETURNING
//     old.*` (Postgres 18) gives back what the row held before, which says whether this took over
//     an EXPIRED lease. A held row gives nothing back.
//   - renew / release / isHeld: the caller's epoch, unreleased, unexpired — zero rows is lost.
//
// The row is never deleted: its epoch must keep counting across every holder.

import type { PrismaClient } from '@prisma/client';

import { takeoverOf } from '../../../core/domain/session-lease.js';
import type {
  ISessionLeaseStore,
  SessionLeaseGrant,
  SessionLeaseRow,
} from '../../../core/ports/SessionLease.port.js';

interface AcquiredRow {
  epoch: bigint;
  holder: string;
  expires_at: Date;
  old_key: string | null;
  old_released_at: Date | null;
  old_expires_at: Date | null;
}

export class PrismaSessionLeaseStore implements ISessionLeaseStore {
  constructor(private readonly prisma: PrismaClient) {}

  async acquire(key: string, holder: string, ttlMs: number): Promise<SessionLeaseGrant | null> {
    const rows = await this.prisma.$queryRaw<AcquiredRow[]>`
      INSERT INTO "agent_execution"."session_leases" AS l
        (key, epoch, holder, acquired_at, renewed_at, expires_at, released_at)
      VALUES (
        ${key}, 1, ${holder}, now(), now(),
        now() + ${ttlMs}::double precision * interval '1 millisecond', NULL
      )
      ON CONFLICT (key) DO UPDATE SET
        epoch = l.epoch + 1,
        holder = EXCLUDED.holder,
        acquired_at = EXCLUDED.acquired_at,
        renewed_at = EXCLUDED.renewed_at,
        expires_at = EXCLUDED.expires_at,
        released_at = NULL
      WHERE l.released_at IS NOT NULL OR l.expires_at < now()
      RETURNING new.epoch, new.holder, new.expires_at,
        old.key AS old_key, old.released_at AS old_released_at, old.expires_at AS old_expires_at`;
    const row = rows.at(0);
    if (row === undefined) return null;
    const previous =
      row.old_key === null || row.old_expires_at === null
        ? null
        : { releasedAt: row.old_released_at, expiresAt: row.old_expires_at };
    return {
      key,
      epoch: Number(row.epoch),
      holder: row.holder,
      expiresAt: row.expires_at,
      previous,
      takeover: takeoverOf(previous),
    };
  }

  async renew(key: string, epoch: number, ttlMs: number): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "agent_execution"."session_leases"
      SET renewed_at = now(),
          expires_at = now() + ${ttlMs}::double precision * interval '1 millisecond'
      WHERE key = ${key} AND epoch = ${BigInt(epoch)}::bigint
        AND released_at IS NULL AND expires_at > now()`;
    return count === 1;
  }

  async release(key: string, epoch: number): Promise<boolean> {
    const count = await this.prisma.$executeRaw`
      UPDATE "agent_execution"."session_leases"
      SET released_at = now()
      WHERE key = ${key} AND epoch = ${BigInt(epoch)}::bigint
        AND released_at IS NULL AND expires_at > now()`;
    return count === 1;
  }

  async isHeld(key: string, epoch: number): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ held: number }[]>`
      SELECT 1 AS held FROM "agent_execution"."session_leases"
      WHERE key = ${key} AND epoch = ${BigInt(epoch)}::bigint
        AND released_at IS NULL AND expires_at > now()`;
    return rows.length === 1;
  }

  async read(key: string): Promise<SessionLeaseRow | null> {
    const row = await this.prisma.sessionLease.findUnique({ where: { key } });
    if (row === null) return null;
    return {
      key: row.key,
      epoch: Number(row.epoch),
      holder: row.holder,
      acquiredAt: row.acquiredAt,
      renewedAt: row.renewedAt,
      expiresAt: row.expiresAt,
      releasedAt: row.releasedAt,
    };
  }
}
