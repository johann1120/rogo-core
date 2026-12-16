// AnalysisStore on Postgres (_plans/cr-retro/run-analysis-service.md, 5.1). An ended analysis is
// never changed: every move is a conditional update on a state that has not ended, and the
// database's trigger refuses anything else.

import { Prisma, type PrismaClient, type RunAnalysis } from '@prisma/client';
import { isRecord } from '@rogo/api-schemas/primitives';

import type {
  Analysis,
  AnalysisEnd,
  AnalysisState,
  Analyst,
  NewAnalysis,
} from '../../../../core/run-analysis/domain/analysis.js';
import type { Asker } from '../../../../core/run-analysis/domain/asker.js';
import type { RunScopeRequest } from '../../../../core/run-analysis/domain/scope.js';
import type {
  AnalysisFilter,
  AnalysisStore,
} from '../../../../core/run-analysis/ports/AnalysisStore.port.js';

function stringsOf(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
}

function rowOf(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export function analysisOf(row: RunAnalysis): Analysis {
  return {
    id: row.id,
    asker: row.asker as unknown as Asker,
    customerId: row.customerId,
    changeRequestId: row.changeRequestId,
    conversationId: row.conversationId,
    scopeRequest: row.scopeRequest as unknown as RunScopeRequest,
    recordIds: stringsOf(row.recordIds) ?? [],
    analyst: row.analyst as Analyst,
    checks: stringsOf(row.checks),
    kind: row.kind,
    question: row.question,
    primer: row.primer,
    state: row.state as AnalysisState,
    answerText: row.answerText,
    answer: rowOf(row.answer),
    evidence: Array.isArray(row.evidence) ? row.evidence : null,
    error: row.error,
    model: row.model,
    harness: row.harness,
    subscriptionLink: rowOf(row.subscriptionLink),
    tokensInput: row.tokensInput,
    tokensOutput: row.tokensOutput,
    costUsd: row.costUsd === null ? null : row.costUsd.toNumber(),
    durationMs: row.durationMs,
    authMode: row.authMode,
    tokensCachedInput: row.tokensCachedInput,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    endedAt: row.endedAt,
  };
}

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;
const nullableJson = (value: unknown) => (value === null ? Prisma.DbNull : json(value));

export class PrismaAnalysisStore implements AnalysisStore {
  constructor(private readonly prisma: PrismaClient) {}

  async create(analysis: NewAnalysis): Promise<Analysis> {
    const row = await this.prisma.runAnalysis.create({
      data: {
        id: analysis.id,
        askerKind: analysis.asker.kind,
        asker: json(analysis.asker),
        customerId: analysis.customerId,
        changeRequestId: analysis.changeRequestId,
        askedByActivityId: analysis.asker.kind === 'step' ? analysis.asker.activityRecordId : null,
        conversationId: analysis.conversationId,
        scopeRequest: json(analysis.scopeRequest),
        recordIds: json(analysis.recordIds),
        analyst: analysis.analyst,
        checks: nullableJson(analysis.checks),
        kind: analysis.kind,
        question: analysis.question,
        primer: analysis.primer ?? null,
        state: analysis.state,
        ...(analysis.state === 'running' && { startedAt: new Date() }),
      },
    });
    return analysisOf(row);
  }

  async markRunning(analysisId: string): Promise<boolean> {
    const { count } = await this.prisma.runAnalysis.updateMany({
      where: { id: analysisId, state: 'queued' },
      data: { state: 'running', startedAt: new Date() },
    });
    return count > 0;
  }

  async end(analysisId: string, end: AnalysisEnd): Promise<boolean> {
    const usage = end.usage ?? {};
    const { count } = await this.prisma.runAnalysis.updateMany({
      where: { id: analysisId, state: { in: ['queued', 'running'] } },
      data: {
        state: end.state,
        ...(end.state === 'answered'
          ? {
              answerText: end.answerText,
              answer: nullableJson(end.answer),
              evidence: nullableJson(end.evidence),
            }
          : { error: end.error }),
        ...(usage.model != null && { model: usage.model }),
        ...(usage.harness != null && { harness: usage.harness }),
        ...(usage.subscriptionLink != null && { subscriptionLink: json(usage.subscriptionLink) }),
        ...(usage.tokensInput != null && { tokensInput: usage.tokensInput }),
        ...(usage.tokensOutput != null && { tokensOutput: usage.tokensOutput }),
        ...(usage.costUsd != null && { costUsd: new Prisma.Decimal(usage.costUsd) }),
        ...(usage.durationMs != null && { durationMs: usage.durationMs }),
        // In the same one end update as the rest: an ended analysis never takes them.
        ...(usage.authMode != null && { authMode: usage.authMode }),
        ...(usage.tokensCachedInput != null && { tokensCachedInput: usage.tokensCachedInput }),
        endedAt: new Date(),
      },
    });
    return count > 0;
  }

  async get(analysisId: string): Promise<Analysis | null> {
    const row = await this.prisma.runAnalysis.findUnique({ where: { id: analysisId } });
    return row === null ? null : analysisOf(row);
  }

  async list(filter: AnalysisFilter): Promise<Analysis[]> {
    const rows = await this.prisma.runAnalysis.findMany({
      where: {
        ...(filter.changeRequestId !== undefined && { changeRequestId: filter.changeRequestId }),
        ...(filter.conversationId !== undefined && { conversationId: filter.conversationId }),
        ...(filter.customerId !== undefined && { customerId: filter.customerId }),
        ...(filter.states !== undefined && { state: { in: [...filter.states] } }),
        ...(filter.askedByActivityId !== undefined && {
          askedByActivityId: filter.askedByActivityId,
        }),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(filter.limit ?? 50, 1), 500),
    });
    return rows.map((row) => analysisOf(row));
  }
}
