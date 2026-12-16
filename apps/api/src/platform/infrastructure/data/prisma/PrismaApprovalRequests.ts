// The approval requests' store on Postgres (_plans/change-request-agent-interface.md, 2.1–2.4):
// schema `platform`. Every status change is one conditional `UPDATE … WHERE status = …
// RETURNING`, so of two racing callers exactly one gets the row back. "A second identical call
// while the first is pending returns the same request" rests on the partial unique index
// `agent_action_requests_one_pending_per_call` (dedupe_key WHERE status = 'pending'): the insert
// is `ON CONFLICT DO NOTHING` and the loser reads the winner's row. A lease row in `leases` lets
// one sweep pass run at a time across processes (a pooled connection cannot hold a session lock).

import { type AgentActionRequest, Prisma, type PrismaClient } from '@prisma/client';
import type { ActionVia } from '../../../../shared/core/domain/action-audit.js';
import type { ISweepLeases } from '../../../../shared/core/ports/SweepLeases.port.js';
import type {
  ApprovalClaim,
  ApprovalReference,
  ApprovalRequest,
  ApprovalRequestFilter,
  ApprovalRequests,
  ApprovalResult,
  ApprovalStatus,
  ApprovalSubject,
  NewApprovalRequest,
} from '../../../core/agent-approvals/ApprovalRequests.port.js';

const LEASE_KEY = 'sweep_lease';
const DEFAULT_LIMIT = 50;
// The insert loses to a pending row that is decided before it can be read: try again.
const CREATE_ATTEMPTS = 3;

// A row as `RETURNING *` gives it: the columns' own names.
interface RawRow {
  id: string;
  subject_kind: string;
  subject_id: string;
  tool: string;
  args: unknown;
  facts: unknown;
  reason: string;
  requested_by: string;
  requested_by_sub: string | null;
  via: unknown;
  dedupe_key: string;
  status: string;
  decided_by: string | null;
  decided_at: Date | null;
  claimed_at: Date | null;
  execution_id: string | null;
  result: unknown;
  expires_at: Date;
  created_at: Date;
  updated_at: Date;
}

function requestOf(row: AgentActionRequest): ApprovalRequest {
  return {
    id: row.id,
    subject: { kind: row.subjectKind as ApprovalSubject['kind'], id: row.subjectId },
    tool: row.tool,
    args: row.args as Record<string, unknown>,
    facts: row.facts as Record<string, unknown>,
    reason: row.reason,
    requestedBy: row.requestedBy,
    requestedBySub: row.requestedBySub,
    via: (row.via ?? null) as ActionVia | null,
    dedupeKey: row.dedupeKey,
    status: row.status as ApprovalStatus,
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt,
    claimedAt: row.claimedAt,
    executionId: row.executionId,
    result: (row.result ?? null) as ApprovalResult | null,
    expiresAt: row.expiresAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function rawOf(row: RawRow): ApprovalRequest {
  return {
    id: row.id,
    subject: { kind: row.subject_kind as ApprovalSubject['kind'], id: row.subject_id },
    tool: row.tool,
    args: row.args as Record<string, unknown>,
    facts: row.facts as Record<string, unknown>,
    reason: row.reason,
    requestedBy: row.requested_by,
    requestedBySub: row.requested_by_sub,
    via: (row.via ?? null) as ActionVia | null,
    dedupeKey: row.dedupe_key,
    status: row.status as ApprovalStatus,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    claimedAt: row.claimed_at,
    executionId: row.execution_id,
    result: (row.result ?? null) as ApprovalResult | null,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function firstOf(rows: RawRow[]): ApprovalRequest | null {
  const [row] = rows;
  return row === undefined ? null : rawOf(row);
}

export interface PrismaApprovalRequestsOptions {
  // Lets a contract suite take its own lease beside the running api's.
  readonly leaseKey?: string;
}

export class PrismaApprovalRequests implements ApprovalRequests {
  private readonly leaseKey: string;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly leases: ISweepLeases,
    options: PrismaApprovalRequestsOptions = {},
  ) {
    this.leaseKey = options.leaseKey ?? LEASE_KEY;
  }

  async createOrFindPending(
    input: NewApprovalRequest,
  ): Promise<{ request: ApprovalRequest; created: boolean }> {
    // A pending one whose time is up does not stand in for the new call.
    await this.prisma.$executeRaw`
      UPDATE platform.agent_action_requests
         SET status = 'expired', decided_at = ${input.at}, updated_at = ${input.at}
       WHERE dedupe_key = ${input.dedupeKey} AND status = 'pending' AND expires_at <= ${input.at}`;
    const args = JSON.stringify(input.args);
    const facts = JSON.stringify(input.facts);
    const via = input.via === undefined || input.via === null ? null : JSON.stringify(input.via);
    for (let attempt = 0; attempt < CREATE_ATTEMPTS; attempt += 1) {
      const inserted = await this.prisma.$queryRaw<RawRow[]>`
        INSERT INTO platform.agent_action_requests
          (id, subject_kind, subject_id, tool, args, facts, reason, requested_by, requested_by_sub, via, dedupe_key,
           status, expires_at, created_at, updated_at)
        VALUES (${input.id}::uuid, ${input.subject.kind}, ${input.subject.id}::uuid, ${input.tool},
                ${args}::jsonb, ${facts}::jsonb, ${input.reason}, ${input.requestedBy},
                ${input.requestedBySub}, ${via}::jsonb, ${input.dedupeKey}, 'pending', ${input.expiresAt}, ${input.at},
                ${input.at})
        ON CONFLICT (dedupe_key) WHERE status = 'pending' DO NOTHING
        RETURNING *`;
      const created = firstOf(inserted);
      if (created !== null) return { request: created, created: true };
      const existing = await this.prisma.agentActionRequest.findFirst({
        where: { dedupeKey: input.dedupeKey, status: 'pending' },
      });
      if (existing !== null) return { request: requestOf(existing), created: false };
    }
    throw new Error(`agent_action_requests: could not store or find ${input.dedupeKey}`);
  }

  async byId(id: string): Promise<ApprovalRequest | null> {
    const row = await this.prisma.agentActionRequest.findUnique({ where: { id } });
    return row === null ? null : requestOf(row);
  }

  private query(filter: ApprovalRequestFilter) {
    return {
      where: {
        ...(filter.status === undefined ? {} : { status: { in: [...filter.status] } }),
        ...(filter.requestedBy === undefined ? {} : { requestedBy: filter.requestedBy }),
        ...(filter.requestedBySub === undefined ? {} : { requestedBySub: filter.requestedBySub }),
        ...(filter.requestedByPrefix === undefined
          ? {}
          : { requestedBy: { startsWith: filter.requestedByPrefix } }),
        ...(filter.decidedSince === undefined ? {} : { decidedAt: { gt: filter.decidedSince } }),
        ...(filter.subject === undefined
          ? {}
          : { subjectKind: filter.subject.kind, subjectId: filter.subject.id }),
        ...(filter.before === undefined
          ? {}
          : {
              OR: [
                { createdAt: { lt: filter.before.createdAt } },
                { createdAt: filter.before.createdAt, id: { lt: filter.before.id } },
              ],
            }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: filter.limit ?? DEFAULT_LIMIT,
    } satisfies Prisma.AgentActionRequestFindManyArgs;
  }

  async references(filter: ApprovalRequestFilter): Promise<ApprovalReference[]> {
    const rows = await this.prisma.agentActionRequest.findMany({
      ...this.query(filter),
      select: { id: true, subjectKind: true, subjectId: true, createdAt: true },
    });
    return rows.map((row) => ({
      id: row.id,
      subject: { kind: row.subjectKind as ApprovalSubject['kind'], id: row.subjectId },
      createdAt: row.createdAt,
    }));
  }

  async list(filter: ApprovalRequestFilter): Promise<ApprovalRequest[]> {
    const rows = await this.prisma.agentActionRequest.findMany(this.query(filter));
    return rows.map((row) => requestOf(row));
  }

  async claim(id: string, claim: ApprovalClaim): Promise<ApprovalRequest | null> {
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      UPDATE platform.agent_action_requests
         SET status = 'claimed', decided_by = ${claim.decidedBy}, claimed_at = ${claim.at},
             execution_id = ${claim.executionId}::uuid, updated_at = ${claim.at}
       WHERE id = ${id}::uuid AND status = 'pending' AND expires_at > ${claim.at}
      RETURNING *`;
    return firstOf(rows);
  }

  async decidePending(
    id: string,
    to: 'rejected' | 'withdrawn',
    by: string,
    at: Date,
    requesterIds: readonly string[] = [by],
  ): Promise<ApprovalRequest | null> {
    const matches =
      requesterIds.length === 0
        ? Prisma.sql`FALSE`
        : Prisma.sql`requested_by IN (${Prisma.join([...requesterIds])})`;
    const requester = to === 'withdrawn' ? matches : Prisma.sql`TRUE`;
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      UPDATE platform.agent_action_requests
         SET status = ${to}, decided_by = ${by}, decided_at = ${at}, updated_at = ${at}
       WHERE id = ${id}::uuid AND status = 'pending'
         AND ${requester}
      RETURNING *`;
    return firstOf(rows);
  }

  async expireDue(at: Date, id?: string): Promise<ApprovalRequest[]> {
    const rows =
      id === undefined
        ? await this.prisma.$queryRaw<RawRow[]>`
            UPDATE platform.agent_action_requests
               SET status = 'expired', decided_at = ${at}, updated_at = ${at}
             WHERE status = 'pending' AND expires_at <= ${at}
            RETURNING *`
        : await this.prisma.$queryRaw<RawRow[]>`
            UPDATE platform.agent_action_requests
               SET status = 'expired', decided_at = ${at}, updated_at = ${at}
             WHERE id = ${id}::uuid AND status = 'pending' AND expires_at <= ${at}
            RETURNING *`;
    return rows.map((row) => rawOf(row));
  }

  async finish(
    id: string,
    executionId: string,
    outcome: { status: 'approved' | 'failed'; result: ApprovalResult; at: Date },
  ): Promise<ApprovalRequest | null> {
    const result = JSON.stringify(outcome.result);
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      UPDATE platform.agent_action_requests
         SET status = ${outcome.status}, result = ${result}::jsonb, decided_at = ${outcome.at},
             updated_at = ${outcome.at}
       WHERE id = ${id}::uuid AND status = 'claimed' AND execution_id = ${executionId}::uuid
      RETURNING *`;
    return firstOf(rows);
  }

  async claimedBefore(before: Date, limit: number): Promise<ApprovalRequest[]> {
    const rows = await this.prisma.agentActionRequest.findMany({
      where: { status: 'claimed', claimedAt: { lt: before } },
      orderBy: [{ claimedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((row) => requestOf(row));
  }

  async reclaim(id: string, previous: Date, at: Date): Promise<ApprovalRequest | null> {
    const rows = await this.prisma.$queryRaw<RawRow[]>`
      UPDATE platform.agent_action_requests
         SET claimed_at = ${at}, updated_at = ${at}
       WHERE id = ${id}::uuid AND status = 'claimed' AND claimed_at = ${previous}
      RETURNING *`;
    return firstOf(rows);
  }

  takeLease(holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(`platform.leases:${this.leaseKey}`, holder, ttlMs);
  }

  releaseLease(holder: string): Promise<void> {
    return this.leases.release(`platform.leases:${this.leaseKey}`, holder);
  }
}
