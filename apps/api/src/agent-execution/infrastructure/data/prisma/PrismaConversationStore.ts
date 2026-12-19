// Conversation records in Postgres (`agent_execution.conversations`;
// _plans/mvp-rework/02-base-conversation.md, "Data model and migration"). The table is shared by
// every purpose; the base reads and writes only the columns every purpose has. Target chat's own
// columns (`descriptor`, `descriptor_version`, `session_open`) are its store's.
//
// The open one a person keeps on a subject (`findOpen`, `createUnlessOpen`;
// _plans/conversation-windows-and-detail-level.md 4.2) is read on `(purpose, state)` and the
// match's columns, its `ref` fields by JSON path. No index says "one open per match": the write
// takes a transaction-scoped advisory lock on the match first, looks again, and writes only when
// none is open, so two at once run one after the other and the second hands back the first's row.

import type { Conversation, Prisma, PrismaClient } from '@prisma/client';

import type {
  ConversationPosition,
  ConversationRecord,
  ConversationState,
  ConversationStore,
  NewConversationRecord,
  OpenConversationMatch,
} from '../../../core/ports/ConversationStore.port.js';

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

// The order `lastActiveFirst` keeps in memory.
const LAST_ACTIVE_FIRST: Prisma.ConversationOrderByWithRelationInput[] = [
  { lastActivityAt: 'desc' },
  { createdAt: 'desc' },
  { id: 'desc' },
];

function afterWhere(after: ConversationPosition | undefined): Prisma.ConversationWhereInput {
  if (after === undefined) return {};
  const { lastActivityAt, createdAt, id } = after;
  return {
    OR: [
      { lastActivityAt: { lt: lastActivityAt } },
      { lastActivityAt, createdAt: { lt: createdAt } },
      { lastActivityAt, createdAt, id: { lt: id } },
    ],
  };
}

function openWhere(match: OpenConversationMatch): Prisma.ConversationWhereInput {
  return { ...matchWhere(match), state: 'open' };
}

function matchWhere(match: OpenConversationMatch): Prisma.ConversationWhereInput {
  return {
    purpose: match.purpose,
    customerId: match.customerId,
    openedBy: match.openedBy,
    AND: Object.entries(match.ref).map(([field, value]) => ({
      ref: { path: [field], equals: value },
    })),
  };
}

// One key per match: its ref fields sorted, so the same match always takes the same lock.
function lockKeyOf(match: OpenConversationMatch): string {
  const ref = Object.entries(match.ref)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([field, value]) => `${field}=${value}`)
    .join('&');
  return `conversation-open:${match.purpose}:${match.customerId}:${match.openedBy}:${ref}`;
}

function dataOf(record: NewConversationRecord): Prisma.ConversationUncheckedCreateInput {
  return {
    id: record.id,
    purpose: record.purpose,
    type: record.type,
    ref: json(record.ref),
    customerId: record.customerId,
    openedBy: record.openedBy,
    activityType: record.activityType,
    agentId: record.agentId,
    sessionKey: record.sessionKey,
  };
}

function recordOf(row: Conversation): ConversationRecord {
  return {
    id: row.id,
    purpose: row.purpose,
    type: row.type,
    ref: row.ref,
    customerId: row.customerId,
    openedBy: row.openedBy,
    activityType: row.activityType,
    agentId: row.agentId,
    sessionKey: row.sessionKey,
    state: row.state as ConversationState,
    createdAt: row.createdAt,
    lastActivityAt: row.lastActivityAt,
    closedAt: row.closedAt,
    name: row.name,
    pinnedAt: row.pinnedAt,
  };
}

function likeOf(q: string): string {
  const escaped = q
    .replaceAll('\\', String.raw`\\`)
    .replaceAll('%', String.raw`\%`)
    .replaceAll('_', String.raw`\_`);
  return `%${escaped}%`;
}

export class PrismaConversationStore implements ConversationStore {
  constructor(private readonly prisma: PrismaClient) {}

  async create(record: NewConversationRecord): Promise<ConversationRecord> {
    const row = await this.prisma.conversation.create({ data: dataOf(record) });
    return recordOf(row);
  }

  async get(id: string): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findUnique({ where: { id } });
    return row === null ? null : recordOf(row);
  }

  async touch(id: string, at: Date): Promise<void> {
    await this.prisma.conversation.updateMany({ where: { id }, data: { lastActivityAt: at } });
  }

  async close(id: string, at: Date): Promise<boolean> {
    const { count } = await this.prisma.conversation.updateMany({
      where: { id, state: 'open' },
      data: { state: 'closed', closedAt: at },
    });
    return count > 0;
  }

  async closedSince(purposes: readonly string[], since: Date): Promise<string[]> {
    if (purposes.length === 0) return [];
    const rows = await this.prisma.conversation.findMany({
      where: { purpose: { in: [...purposes] }, state: 'closed', closedAt: { lt: since } },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  async findOpen(match: OpenConversationMatch): Promise<ConversationRecord | null> {
    const row = await this.prisma.conversation.findFirst({
      where: openWhere(match),
      orderBy: LAST_ACTIVE_FIRST,
    });
    return row === null ? null : recordOf(row);
  }

  async listOf(
    match: OpenConversationMatch,
    limit: number,
    after?: ConversationPosition,
    q?: string,
  ): Promise<ConversationRecord[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { AND: [matchWhere(match), afterWhere(after), await this.queryWhere(match, q)] },
      orderBy: LAST_ACTIVE_FIRST,
      take: limit,
    });
    return rows.map((row) => recordOf(row));
  }

  async pinnedOf(
    match: OpenConversationMatch,
    limit: number,
    q?: string,
  ): Promise<ConversationRecord[]> {
    const rows = await this.prisma.conversation.findMany({
      where: {
        AND: [matchWhere(match), { pinnedAt: { not: null } }, await this.queryWhere(match, q)],
      },
      orderBy: [{ pinnedAt: 'desc' }, ...LAST_ACTIVE_FIRST],
      take: limit,
    });
    return rows.map((row) => recordOf(row));
  }

  async rename(id: string, name: string | null): Promise<boolean> {
    const { count } = await this.prisma.conversation.updateMany({ where: { id }, data: { name } });
    return count > 0;
  }

  async pin(id: string, at: Date | null): Promise<boolean> {
    const { count } = await this.prisma.conversation.updateMany({
      where: { id },
      data: { pinnedAt: at },
    });
    return count > 0;
  }

  private async queryWhere(
    match: OpenConversationMatch,
    q: string | undefined,
  ): Promise<Prisma.ConversationWhereInput> {
    if (q === undefined || q === '') return {};
    const like = likeOf(q);
    const rows = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM agent_execution.conversations
      WHERE purpose = ${match.purpose}
        AND customer_id = ${match.customerId}::uuid
        AND opened_by = ${match.openedBy}
        AND (name ILIKE ${like} OR ref->>'name' ILIKE ${like})`;
    return { id: { in: rows.map((row) => row.id) } };
  }

  countOpen(match: OpenConversationMatch): Promise<number> {
    return this.prisma.conversation.count({ where: openWhere(match) });
  }

  async createUnlessOpen(
    record: NewConversationRecord,
    match: OpenConversationMatch,
  ): Promise<{ record: ConversationRecord; created: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const key = lockKeyOf(match);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      const open = await tx.conversation.findFirst({
        where: openWhere(match),
        orderBy: LAST_ACTIVE_FIRST,
      });
      if (open !== null) return { record: recordOf(open), created: false };
      const row = await tx.conversation.create({ data: dataOf(record) });
      return { record: recordOf(row), created: true };
    });
  }
}
