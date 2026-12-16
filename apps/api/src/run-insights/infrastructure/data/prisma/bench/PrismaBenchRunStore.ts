// `run_insights.bench_runs` (post-deploy-bench 3.1): the bench runs of this stack. A start inserts
// by its idempotency key — a repeat, or two starts racing on one key, answer the one row — and every
// later write is conditional on the row still being open, so a finished run never changes.

import { Prisma, type PrismaClient, type BenchRun as Row } from '@prisma/client';
import { BENCH_VERDICTS, type BenchVerdict } from '../../../../core/bench/framework/domain.js';
import { BENCH_RUN_STATUSES, type BenchRunStatus } from '../../../../core/bench/framework/ports.js';
import type {
  BenchRunPatch,
  BenchRunRow,
  BenchRunStore,
  NewBenchRun,
} from '../../../../core/bench/runs/bench-runs.js';

const REQUIRED_BY = new Set(['admin', 'mcp', 'cli']);

function statusOf(value: string): BenchRunStatus {
  const status = BENCH_RUN_STATUSES.find((known) => known === value);
  if (status === undefined) throw new Error(`bench_runs: unknown status ${value}`);
  return status;
}

function verdictOf(value: string | null): BenchVerdict | null {
  return BENCH_VERDICTS.find((known) => known === value) ?? null;
}

function digestsOf(value: Prisma.JsonValue): BenchRunRow['digests'] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {};
  const digests: BenchRunRow['digests'] = {};
  const stored = new Map(Object.entries(value));
  for (const part of ['api', 'web', 'worker'] as const) {
    const digest = stored.get(part);
    if (typeof digest === 'string') Object.assign(digests, { [part]: digest });
  }
  return digests;
}

const iso = (at: Date | null): string | null => (at === null ? null : at.toISOString());

export function benchRunRowOf(row: Row): BenchRunRow {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    stack: row.stack,
    suite: row.suite,
    sha: row.sha,
    buildId: row.buildId,
    digests: digestsOf(row.digests),
    profile: row.profile,
    label: row.label,
    requiredBy:
      row.requiredBy !== null && REQUIRED_BY.has(row.requiredBy)
        ? (row.requiredBy as BenchRunRow['requiredBy'])
        : null,
    status: statusOf(row.status),
    verdict: verdictOf(row.verdict),
    decidedBy: row.decidedBy,
    reason: row.reason,
    comparisonKey: row.comparisonKey,
    referenceRunId: row.referenceRunId,
    reportJson: row.reportJson,
    reportMarkdown: row.reportMarkdown,
    crIds: row.crIds,
    intakeIds: row.intakeIds,
    pid: row.pid,
    createdAt: row.createdAt.toISOString(),
    startedAt: iso(row.startedAt),
    finishedAt: iso(row.finishedAt),
  };
}

function dataOf(patch: BenchRunPatch): Prisma.BenchRunUpdateManyMutationInput {
  const { startedAt, finishedAt, ...rest } = patch;
  return {
    ...rest,
    ...(startedAt !== undefined && { startedAt: startedAt === null ? null : new Date(startedAt) }),
    ...(finishedAt !== undefined && {
      finishedAt: finishedAt === null ? null : new Date(finishedAt),
    }),
  };
}

export class PrismaBenchRunStore implements BenchRunStore {
  constructor(private readonly prisma: PrismaClient) {}

  async insert(row: NewBenchRun): Promise<{ row: BenchRunRow; created: boolean }> {
    try {
      const created = await this.prisma.benchRun.create({
        data: { ...row, requiredBy: row.requiredBy ?? null, status: 'queued' },
      });
      return { row: benchRunRowOf(created), created: true };
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
        throw error;
      }
      const existing = await this.prisma.benchRun.findUnique({
        where: { idempotencyKey: row.idempotencyKey },
      });
      if (existing === null) throw error;
      return { row: benchRunRowOf(existing), created: false };
    }
  }

  async get(id: string): Promise<BenchRunRow | null> {
    const row = await this.prisma.benchRun.findUnique({ where: { id } });
    return row === null ? null : benchRunRowOf(row);
  }

  async list(filter: { limit: number; status?: BenchRunStatus }): Promise<BenchRunRow[]> {
    const rows = await this.prisma.benchRun.findMany({
      where: filter.status === undefined ? {} : { status: filter.status },
      orderBy: { createdAt: 'desc' },
      take: filter.limit,
    });
    return rows.map((row) => benchRunRowOf(row));
  }

  async open(stack: string): Promise<BenchRunRow[]> {
    const rows = await this.prisma.benchRun.findMany({
      where: { stack, status: { in: ['queued', 'running'] } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => benchRunRowOf(row));
  }

  async update(
    id: string,
    patch: BenchRunPatch,
    when: readonly BenchRunStatus[] = ['queued', 'running'],
  ): Promise<BenchRunRow | null> {
    await this.prisma.benchRun.updateMany({
      where: { id, status: { in: [...when] } },
      data: dataOf(patch),
    });
    return this.get(id);
  }

  async addOwned(id: string, owned: { crId?: string; intakeId?: string }): Promise<void> {
    // One statement each, so a CR announced twice is kept once.
    if (owned.crId !== undefined) {
      await this.prisma.$executeRaw`
        UPDATE "run_insights"."bench_runs"
           SET "cr_ids" = array_append("cr_ids", ${owned.crId})
         WHERE "id" = ${id} AND NOT (${owned.crId} = ANY("cr_ids"))`;
    }
    if (owned.intakeId !== undefined) {
      await this.prisma.$executeRaw`
        UPDATE "run_insights"."bench_runs"
           SET "intake_ids" = array_append("intake_ids", ${owned.intakeId})
         WHERE "id" = ${id} AND NOT (${owned.intakeId} = ANY("intake_ids"))`;
    }
  }
}
