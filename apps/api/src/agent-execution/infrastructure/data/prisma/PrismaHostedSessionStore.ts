// What resuming a hosted session needs, in `hosted_sessions`, one row per
// session key (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk
// 4b). Money is Decimal(14,10) in the table and a number here, as on
// `agent_sessions`: null stays null (billed, amount unknown), never zero.
//
// Since _plans/mvp-rework/01-session-resume.md the row is the resume anchor of
// any resumable session, hosted or headless (Decision 2), and its anchor writes
// are FENCED by the session lease (Decision 1): one statement that writes only
// while the caller's epoch holds the key's lease, unreleased and unexpired, by
// the database's clock — creating the row when it is missing, as the upserts
// below always did.

import { Prisma, type PrismaClient } from '@prisma/client';

import type { FeatureRunOwner } from '../../../../change-requests/core/domain/run-owner.js';
import type { TokenUsage } from '../../../core/domain/agent.js';
import {
  isSessionEndReason,
  type SessionBaseline,
  type SessionSeat,
} from '../../../core/domain/session-anchor.js';
import {
  isSessionDriver,
  type LeaseHolder,
  type SessionDriver,
} from '../../../core/domain/session-lease.js';
import {
  type AnchorWrite,
  type HostedSessionRow,
  type HostedSessionStatus,
  type IHostedSessionStore,
  isHostedSessionStatus,
} from '../../../core/ports/HostedSessionStore.port.js';

type Row = Prisma.HostedSessionGetPayload<object>;

export class PrismaHostedSessionStore implements IHostedSessionStore {
  constructor(private readonly prisma: PrismaClient) {}

  async get(key: string): Promise<HostedSessionRow | null> {
    const row = await this.prisma.hostedSession.findUnique({ where: { key } });
    return row === null ? null : toRow(row);
  }

  async markLive(
    key: string,
    input: { owner: FeatureRunOwner | null; maxBudgetUsd: number | null },
  ): Promise<void> {
    const owner =
      input.owner === null ? {} : { ownerFeature: input.owner.feature, ownerId: input.owner.id };
    const maxBudgetUsd = decimalOrNull(input.maxBudgetUsd);
    await this.prisma.hostedSession.upsert({
      where: { key },
      create: { key, status: 'live', maxBudgetUsd, ...owner },
      update: { status: 'live', maxBudgetUsd, ...owner },
    });
  }

  async setStatus(key: string, status: HostedSessionStatus): Promise<void> {
    await this.prisma.hostedSession.updateMany({ where: { key }, data: { status } });
  }

  async setProviderSessionId(key: string, providerSessionId: string | null): Promise<void> {
    if (providerSessionId === null) {
      // Forgetting an anchor there is no row for is nothing to do.
      await this.prisma.hostedSession.updateMany({ where: { key }, data: { providerSessionId } });
      return;
    }
    await this.prisma.hostedSession.upsert({
      where: { key },
      create: { key, status: 'live', providerSessionId },
      update: { providerSessionId },
    });
  }

  async recordResult(
    key: string,
    result: { costUsd: number | null; resultSubtype: string | null },
  ): Promise<void> {
    const data = {
      costUsd: decimalOrNull(result.costUsd),
      lastResultSubtype: result.resultSubtype,
    };
    await this.prisma.hostedSession.upsert({
      where: { key },
      create: { key, status: 'ended', ...data },
      update: data,
    });
  }

  async parkAllLive(): Promise<HostedSessionRow[]> {
    const rows = await this.prisma.hostedSession.updateManyAndReturn({
      where: { status: 'live' },
      data: { status: 'parked' },
    });
    return rows.map((row) => toRow(row));
  }

  // `INSERT … SELECT … WHERE EXISTS (lease) ON CONFLICT (key) DO UPDATE`: with the lease lost the
  // SELECT yields no row, so nothing is inserted and nothing updated — zero rows is fenced.
  async writeAnchor(key: string, epoch: number, write: AnchorWrite): Promise<boolean> {
    const columns = anchorColumns(write);
    const status = write.status ?? 'live';
    const names = Prisma.join(
      ['key', 'status', 'lease_epoch', 'updated_at', ...columns.map((c) => c.name)].map((name) =>
        Prisma.raw(`"${name}"`),
      ),
    );
    const values = Prisma.join([
      text(key),
      text(status),
      Prisma.sql`${BigInt(epoch)}::bigint`,
      Prisma.sql`now()`,
      ...columns.map((c) => c.value),
    ]);
    const updates = Prisma.join(
      [
        'lease_epoch',
        'updated_at',
        ...(write.status === undefined ? [] : ['status']),
        ...columns.map((c) => c.name),
      ].map((name) => Prisma.raw(`"${name}" = EXCLUDED."${name}"`)),
    );
    const written = await this.prisma.$queryRaw<{ key: string }[]>`
      INSERT INTO "agent_execution"."hosted_sessions" (${names})
      SELECT ${values}
      WHERE EXISTS (
        SELECT 1 FROM "agent_execution"."session_leases" l
        WHERE l.key = ${key} AND l.epoch = ${BigInt(epoch)}::bigint
          AND l.released_at IS NULL AND l.expires_at > now()
      )
      ON CONFLICT ("key") DO UPDATE SET ${updates}
      RETURNING "key"`;
    return written.length === 1;
  }

  // One statement: a live row of this driver (the api also the rows naming no driver) whose
  // lease no live holder holds — none, released, expired, or this host's same driver under an
  // older boot (`isAbandonedLease`, the same rule in code).
  async parkAbandoned(
    holder: Pick<LeaseHolder, 'driver' | 'hostname' | 'bootId'>,
  ): Promise<HostedSessionRow[]> {
    const nullDriverToo = holder.driver === 'api';
    const parked = await this.prisma.$queryRaw<{ key: string }[]>`
      UPDATE "agent_execution"."hosted_sessions" h
      SET status = 'parked', updated_at = now()
      WHERE h.status = 'live'
        AND (h.driver = ${holder.driver} OR (${nullDriverToo} AND h.driver IS NULL))
        AND NOT EXISTS (
          SELECT 1 FROM "agent_execution"."session_leases" l
          WHERE l.key = h.key AND l.released_at IS NULL AND l.expires_at > now()
            AND NOT (
              split_part(l.holder, ':', 1) = ${holder.driver}
              AND split_part(l.holder, ':', 2) = ${holder.hostname}
              AND split_part(l.holder, ':', 3) <> ${holder.bootId}
            )
        )
      RETURNING h.key`;
    if (parked.length === 0) return [];
    const rows = await this.prisma.hostedSession.findMany({
      where: { key: { in: parked.map((row) => row.key) } },
    });
    return rows.map((row) => toRow(row));
  }

  async takeShutdownParked(driver: SessionDriver): Promise<HostedSessionRow[]> {
    const taken = await this.prisma.$queryRaw<{ key: string }[]>`
      UPDATE "agent_execution"."hosted_sessions"
      SET end_reason = 'idle', updated_at = now()
      WHERE status = 'parked' AND end_reason = 'interrupted' AND driver = ${driver}
      RETURNING key`;
    if (taken.length === 0) return [];
    const rows = await this.prisma.hostedSession.findMany({
      where: { key: { in: taken.map((row) => row.key) } },
    });
    return rows.map((row) => toRow(row));
  }

  async keysOfChangeRequest(changeRequestId: string): Promise<string[]> {
    const rows = await this.prisma.hostedSession.findMany({
      where: { changeRequestId },
      select: { key: true },
    });
    return rows.map((row) => row.key);
  }
}

interface AnchorColumn {
  name: string;
  value: Prisma.Sql;
}

function json(value: unknown): Prisma.Sql {
  return value === null ? Prisma.sql`NULL::jsonb` : Prisma.sql`${JSON.stringify(value)}::jsonb`;
}

function text(value: string | null): Prisma.Sql {
  return Prisma.sql`${value}::text`;
}

function uuid(value: string | null): Prisma.Sql {
  return Prisma.sql`${value}::uuid`;
}

function numeric(value: number | null): Prisma.Sql {
  return value === null ? Prisma.sql`NULL::numeric` : Prisma.sql`${String(value)}::numeric`;
}

// The columns a write names, each with its typed value; a field left out is not a column here.
function anchorColumns(write: AnchorWrite): AnchorColumn[] {
  const columns: AnchorColumn[] = [];
  const add = (name: string, value: Prisma.Sql): void => {
    columns.push({ name, value });
  };
  if (write.owner !== undefined) {
    add('owner_feature', text(write.owner?.feature ?? null));
    add('owner_id', uuid(write.owner?.id ?? null));
  }
  if (write.providerSessionId !== undefined) {
    add('provider_session_id', text(write.providerSessionId));
  }
  if (write.costUsd !== undefined) add('cost_usd', numeric(write.costUsd));
  if (write.lastResultSubtype !== undefined) {
    add('last_result_subtype', text(write.lastResultSubtype));
  }
  if (write.maxBudgetUsd !== undefined) add('max_budget_usd', numeric(write.maxBudgetUsd));
  if (write.tuple !== undefined) {
    add('agent_id', uuid(write.tuple.agentId));
    add('harness', text(write.tuple.harness));
    add('model', text(write.tuple.model));
    add('cwd', text(write.tuple.cwd));
    add('look_only', Prisma.sql`${write.tuple.lookOnly}::boolean`);
  }
  if (write.changeRequestId !== undefined) add('change_request_id', uuid(write.changeRequestId));
  if (write.seat !== undefined) add('seat', json(write.seat));
  if (write.activityRecordId !== undefined) {
    add('activity_record_id', uuid(write.activityRecordId));
  }
  if (write.driver !== undefined) add('driver', text(write.driver));
  if (write.endReason !== undefined) add('end_reason', text(write.endReason));
  if (write.baseline !== undefined) add('baseline', json(write.baseline));
  return columns;
}

function decimalOrNull(value: number | null): Prisma.Decimal | null {
  return value === null ? null : new Prisma.Decimal(value);
}

function seatOfJson(value: Prisma.JsonValue | null): SessionSeat | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = new Map(Object.entries(value));
  const text = (name: string): string | null => {
    const v = fields.get(name);
    return typeof v === 'string' ? v : null;
  };
  const changeRequestId = text('changeRequestId');
  const stepId = text('stepId');
  const activityType = text('activityType');
  if (changeRequestId === null || stepId === null || activityType === null) return null;
  const cycle = fields.get('cycle');
  const run = fields.get('run');
  return {
    changeRequestId,
    stepId,
    phaseId: text('phaseId'),
    cycle: typeof cycle === 'number' ? cycle : null,
    activityType,
    member: text('member'),
    ...(typeof run === 'number' && { run }),
  };
}

function baselineOfJson(value: Prisma.JsonValue | null): SessionBaseline | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const fields = new Map(Object.entries(value));
  const n = (name: string): number | null => {
    const v = fields.get(name);
    return typeof v === 'number' ? v : null;
  };
  const usage = fields.get('usage');
  return {
    usage: usage !== null && typeof usage === 'object' ? (usage as unknown as TokenUsage) : null,
    maxRequestIndex: n('maxRequestIndex'),
    costUsd: n('costUsd'),
    ...(fields.has('contextTokens') && { contextTokens: n('contextTokens') }),
  };
}

function toRow(row: Row): HostedSessionRow {
  if (!isHostedSessionStatus(row.status)) {
    throw new Error(`hosted session ${row.key} has an unknown status '${row.status}'`);
  }
  return {
    key: row.key,
    ownerFeature: row.ownerFeature,
    ownerId: row.ownerId,
    status: row.status,
    providerSessionId: row.providerSessionId,
    costUsd: row.costUsd === null ? null : row.costUsd.toNumber(),
    lastResultSubtype: row.lastResultSubtype,
    maxBudgetUsd: row.maxBudgetUsd === null ? null : row.maxBudgetUsd.toNumber(),
    tuple: {
      agentId: row.agentId,
      harness: row.harness,
      model: row.model,
      cwd: row.cwd,
      lookOnly: row.lookOnly,
    },
    changeRequestId: row.changeRequestId,
    seat: seatOfJson(row.seat),
    activityRecordId: row.activityRecordId,
    driver: row.driver !== null && isSessionDriver(row.driver) ? row.driver : null,
    endReason: row.endReason !== null && isSessionEndReason(row.endReason) ? row.endReason : null,
    baseline: baselineOfJson(row.baseline),
    leaseEpoch: row.leaseEpoch === null ? null : Number(row.leaseEpoch),
  };
}
