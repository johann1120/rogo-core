// The known-fact store in Postgres (verified-review-cycle 10.0): `governance.known_facts`, one row
// per repository + functional area + fact key. The JSON columns hold the fact's parts as the wire
// shapes say (`@rogo/api-schemas` `known-facts.ts`), parsed on every read — a row that does not
// parse fails the read, never reads as something else. The columns a query filters on (origin,
// retirement, holder, states) are kept beside them, written from the same record.
//
// `insertIfAbsent` is one INSERT … ON CONFLICT DO NOTHING on the identity, then a read: two writers
// proposing one fact store it once. `replace` is one UPDATE guarded by the version it was read at:
// a writer that lost to another updates nothing and is told so.

import { Prisma, type PrismaClient } from '@prisma/client';
import {
  knownFactHandoffSchema,
  knownFactOriginSchema,
  knownFactRetirementSchema,
  knownFactSourceSchema,
  knownFactStatusSchema,
} from '@rogo/api-schemas';

import type { KnownFactIdentity, KnownFactRecord } from '../../../core/known-facts/fact.js';
import {
  type IKnownFactStore,
  KnownFactIdentityTakenError,
  type KnownFactQuery,
  type NewKnownFact,
} from '../../../core/ports/KnownFacts.port.js';

interface Row {
  id: string;
  repositoryId: string;
  functionalArea: string;
  factKey: string;
  statement: string;
  source: Prisma.JsonValue;
  origin: Prisma.JsonValue;
  status: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  retirement: Prisma.JsonValue;
  handoffState: string;
  handoffChangeRequestId: string | null;
  handoff: Prisma.JsonValue;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

function decode(row: Row): KnownFactRecord {
  const handoffRest =
    row.handoff !== null && typeof row.handoff === 'object' && !Array.isArray(row.handoff)
      ? row.handoff
      : {};
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    functionalArea: row.functionalArea,
    factKey: row.factKey,
    statement: row.statement,
    source: knownFactSourceSchema.parse(row.source),
    origin: knownFactOriginSchema.parse(row.origin),
    status: knownFactStatusSchema.parse(row.status),
    decidedBy: row.decidedBy,
    decidedAt: row.decidedAt?.toISOString() ?? null,
    retirement: row.retirement === null ? null : knownFactRetirementSchema.parse(row.retirement),
    handoff: knownFactHandoffSchema.parse({
      ...handoffRest,
      state: row.handoffState,
      changeRequestId: row.handoffChangeRequestId,
    }),
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// The record's columns, the JSON parts as they are kept.
function columnsOf(fact: Omit<KnownFactRecord, 'id' | 'version' | 'createdAt'>) {
  const { state, changeRequestId, ...handoffRest } = fact.handoff;
  return {
    repositoryId: fact.repositoryId,
    functionalArea: fact.functionalArea,
    factKey: fact.factKey,
    statement: fact.statement,
    source: fact.source as Prisma.InputJsonValue,
    origin: fact.origin as Prisma.InputJsonValue,
    originChangeRequestId: fact.origin.changeRequestId,
    status: fact.status,
    decidedBy: fact.decidedBy,
    decidedAt: fact.decidedAt === null ? null : new Date(fact.decidedAt),
    retirement:
      fact.retirement === null ? Prisma.DbNull : (fact.retirement as Prisma.InputJsonValue),
    retirementChangeRequestId: fact.retirement?.changeRequestId ?? null,
    handoffState: state,
    handoffChangeRequestId: changeRequestId,
    handoff: handoffRest as Prisma.InputJsonValue,
    updatedAt: new Date(fact.updatedAt),
  };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}

export class PrismaKnownFactStore implements IKnownFactStore {
  constructor(private readonly prisma: PrismaClient) {}

  async insertIfAbsent(fact: NewKnownFact): Promise<{ fact: KnownFactRecord; created: boolean }> {
    const columns = columnsOf(fact);
    const { count } = await this.prisma.knownFact.createMany({
      data: [{ ...columns, createdAt: new Date(fact.createdAt) }],
      skipDuplicates: true,
    });
    const stored = await this.byIdentity(fact);
    if (stored === null) throw new Error(`known fact ${fact.factKey} was neither stored nor found`);
    return { fact: stored, created: count === 1 };
  }

  async byId(id: string): Promise<KnownFactRecord | null> {
    const row = await this.prisma.knownFact.findUnique({ where: { id } });
    return row === null ? null : decode(row);
  }

  async byIdentity(identity: KnownFactIdentity): Promise<KnownFactRecord | null> {
    const row = await this.prisma.knownFact.findUnique({
      where: {
        repositoryId_functionalArea_factKey: {
          repositoryId: identity.repositoryId,
          functionalArea: identity.functionalArea,
          factKey: identity.factKey,
        },
      },
    });
    return row === null ? null : decode(row);
  }

  async list(query: KnownFactQuery): Promise<KnownFactRecord[]> {
    const rows = await this.prisma.knownFact.findMany({
      where: {
        ...(query.repositoryId !== undefined && { repositoryId: query.repositoryId }),
        ...(query.originChangeRequestId !== undefined && {
          originChangeRequestId: query.originChangeRequestId,
        }),
        ...(query.flaggedByChangeRequestId !== undefined && {
          retirementChangeRequestId: query.flaggedByChangeRequestId,
        }),
        ...(query.claimedBy !== undefined && {
          handoffState: 'claimed',
          handoffChangeRequestId: query.claimedBy,
        }),
        ...(query.statuses !== undefined && { status: { in: [...query.statuses] } }),
        ...(query.handoffStates !== undefined &&
          query.claimedBy === undefined && { handoffState: { in: [...query.handoffStates] } }),
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const decoded = rows.map((row) => decode(row));
    // `claimedBy` and `handoffStates` together: both hold.
    return query.claimedBy !== undefined && query.handoffStates !== undefined
      ? decoded.filter((fact) => query.handoffStates?.includes(fact.handoff.state) === true)
      : decoded;
  }

  async replace(next: KnownFactRecord, expectedVersion: number): Promise<boolean> {
    const columns = columnsOf(next);
    try {
      const { count } = await this.prisma.knownFact.updateMany({
        where: { id: next.id, version: expectedVersion },
        data: { ...columns, version: expectedVersion + 1 },
      });
      return count === 1;
    } catch (error) {
      if (isUniqueViolation(error)) throw new KnownFactIdentityTakenError(next);
      throw error;
    }
  }
}
