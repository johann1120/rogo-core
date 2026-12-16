// ImprovementSuggestionStore on Postgres (_plans/tech-debt-from-retros/top-improvements-tool.md,
// 3.3): `run_insights.improvement_suggestions`, one row per run. The scope's one-start lease is a
// shared sweep lease (arch.storage-layer #5: fixed-TTL coordination is consolidated), keyed
// `run_insights.improvement_suggestions:<scope>`.

import type { Prisma, PrismaClient, ImprovementSuggestion as Row } from '@prisma/client';

import type { ISweepLeases } from '../../../../../shared/core/ports/SweepLeases.port.js';
import type {
  CandidateSet,
  ImprovementSuggestion,
  NewImprovementSuggestion,
  SuggestionParams,
} from '../../../../core/improvement-suggestions/domain.js';
import type {
  ImprovementSuggestionStore,
  SuggestionPageCursor,
} from '../../../../core/improvement-suggestions/ports/ImprovementSuggestionStore.port.js';

const LEASE_PREFIX = 'run_insights.improvement_suggestions';

function domainOf(row: Row): ImprovementSuggestion {
  return {
    id: row.id,
    askedBy: row.askedBy,
    customerId: row.customerId,
    params: row.params as unknown as SuggestionParams,
    candidates: row.candidates as unknown as CandidateSet,
    analysisId: row.analysisId,
    createdAt: row.createdAt,
  };
}

const NEWEST_FIRST: Prisma.ImprovementSuggestionOrderByWithRelationInput[] = [
  { createdAt: 'desc' },
  { id: 'desc' },
];

export class PrismaImprovementSuggestionStore implements ImprovementSuggestionStore {
  // `leasePrefix`: where the scope leases live (a test takes its own).
  constructor(
    private readonly prisma: PrismaClient,
    private readonly leases: ISweepLeases,
    private readonly options: { leasePrefix?: string } = {},
  ) {}

  async create(suggestion: NewImprovementSuggestion): Promise<ImprovementSuggestion> {
    const row = await this.prisma.improvementSuggestion.create({
      data: {
        id: suggestion.id,
        askedBy: suggestion.askedBy,
        customerId: suggestion.customerId,
        params: suggestion.params as unknown as Prisma.InputJsonValue,
        candidates: suggestion.candidates as unknown as Prisma.InputJsonValue,
        analysisId: suggestion.analysisId,
      },
    });
    return domainOf(row);
  }

  async get(id: string): Promise<ImprovementSuggestion | null> {
    const row = await this.prisma.improvementSuggestion.findUnique({ where: { id } });
    return row === null ? null : domainOf(row);
  }

  async byAnalysis(analysisId: string): Promise<ImprovementSuggestion | null> {
    const row = await this.prisma.improvementSuggestion.findFirst({
      where: { analysisId },
      orderBy: NEWEST_FIRST,
    });
    return row === null ? null : domainOf(row);
  }

  async latest(customerId: string | null): Promise<ImprovementSuggestion | null> {
    const [newest] = await this.recent(customerId, 1);
    return newest ?? null;
  }

  async list(input: {
    customerId: string | null;
    limit: number;
    after?: SuggestionPageCursor;
  }): Promise<ImprovementSuggestion[]> {
    const { after } = input;
    const rows = await this.prisma.improvementSuggestion.findMany({
      where: {
        customerId: input.customerId,
        ...(after !== undefined && {
          OR: [
            { createdAt: { lt: after.createdAt } },
            { createdAt: after.createdAt, id: { lt: after.id } },
          ],
        }),
      },
      orderBy: NEWEST_FIRST,
      take: input.limit,
    });
    return rows.map((row) => domainOf(row));
  }

  async recent(customerId: string | null, limit: number): Promise<ImprovementSuggestion[]> {
    const rows = await this.prisma.improvementSuggestion.findMany({
      where: { customerId },
      orderBy: NEWEST_FIRST,
      take: limit,
    });
    return rows.map((row) => domainOf(row));
  }

  takeLease(scopeKey: string, holder: string, ttlMs: number): Promise<boolean> {
    return this.leases.acquire(this.leaseKey(scopeKey), holder, ttlMs);
  }

  releaseLease(scopeKey: string, holder: string): Promise<void> {
    return this.leases.release(this.leaseKey(scopeKey), holder);
  }

  private leaseKey(scopeKey: string): string {
    return `${this.options.leasePrefix ?? LEASE_PREFIX}:${scopeKey}`;
  }
}
