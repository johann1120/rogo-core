// FindingStore on Postgres (_plans/cr-retro/run-analysis-service.md, 5.1): append-only.

import type { Prisma, PrismaClient, RunAnalysisFinding } from '@prisma/client';

import type {
  Evidence,
  Finding,
  FindingSeverity,
  FindingTarget,
} from '../../../../core/run-analysis/domain/finding.js';
import type {
  FindingStore,
  NewFinding,
} from '../../../../core/run-analysis/ports/FindingStore.port.js';

function findingOf(row: RunAnalysisFinding): Finding {
  return {
    id: row.id,
    analysisId: row.analysisId,
    recordId: row.recordId,
    source: row.source as Finding['source'],
    checkOrKind: row.checkOrKind,
    ...(row.step !== null && { step: row.step }),
    ...(row.key !== null && { key: row.key }),
    category: row.category,
    target: row.target as FindingTarget,
    severity: row.severity as FindingSeverity,
    title: row.title,
    ...(row.suggestion !== null && { suggestion: row.suggestion }),
    fingerprint: row.fingerprint,
    evidence: row.evidence as unknown as Evidence[],
    createdAt: row.createdAt,
  };
}

export class PrismaFindingStore implements FindingStore {
  constructor(private readonly prisma: PrismaClient) {}

  async add(findings: readonly NewFinding[]): Promise<void> {
    if (findings.length === 0) return;
    await this.prisma.runAnalysisFinding.createMany({
      data: findings.map((f) => ({
        id: f.id,
        analysisId: f.analysisId,
        recordId: f.recordId,
        source: f.source,
        checkOrKind: f.checkOrKind,
        step: f.step ?? null,
        key: f.key ?? null,
        category: f.category,
        target: f.target,
        severity: f.severity,
        title: f.title,
        suggestion: f.suggestion ?? null,
        fingerprint: f.fingerprint,
        evidence: f.evidence as unknown as Prisma.InputJsonArray,
      })),
    });
  }

  async byId(findingId: string): Promise<Finding | null> {
    const row = await this.prisma.runAnalysisFinding.findUnique({ where: { id: findingId } });
    return row === null ? null : findingOf(row);
  }

  async ofAnalysis(analysisId: string): Promise<Finding[]> {
    const rows = await this.prisma.runAnalysisFinding.findMany({
      where: { analysisId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => findingOf(row));
  }

  async ofRecord(recordId: string): Promise<Finding[]> {
    const rows = await this.prisma.runAnalysisFinding.findMany({
      where: { recordId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => findingOf(row));
  }

  async byFingerprint(fingerprint: string, limit: number): Promise<Finding[]> {
    const rows = await this.prisma.runAnalysisFinding.findMany({
      where: { fingerprint },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((row) => findingOf(row));
  }
}
