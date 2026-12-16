// The CR store's decisions in Postgres (_plans/one-cr-store.md, 9.6): `governance.design_decision_
// revisions` (one row per revision of a decision file, repository-scoped, plain ids) and
// `governance.design_decision_imports` (the commits whose files were imported). A change request's
// write is its branch's revision; an import lands the files the store did not hold at a commit, and
// marks the commit, in one transaction.

import type { PrismaClient } from '@prisma/client';

import { sha256 } from '../../../../shared/core/domain/content-digest.js';
import type {
  CrDecisionFile,
  CrDecisionRevision,
  ICrDecisions,
} from '../../../core/ports/CrStore.port.js';

export class PrismaCrDecisions implements ICrDecisions {
  constructor(private readonly prisma: PrismaClient) {}

  async written(crId: string, file: CrDecisionFile): Promise<void> {
    const cr = await this.prisma.changeRequest.findUnique({
      where: { id: crId },
      select: { repositoryId: true },
    });
    if (cr === null) throw new Error(`change request ${crId} not found for its decision`);
    const digest = sha256(file.content);
    await this.prisma.designDecisionRevision.upsert({
      where: {
        repositoryId_opId: {
          repositoryId: cr.repositoryId,
          opId: `cr:${crId}:${digest}:${file.decisionId}`,
        },
      },
      create: {
        repositoryId: cr.repositoryId,
        decisionId: file.decisionId,
        content: file.content,
        digest,
        changeRequestId: crId,
        landedSha: null,
        opId: `cr:${crId}:${digest}:${file.decisionId}`,
      },
      update: {},
    });
  }

  async revisions(repositoryId: string): Promise<CrDecisionRevision[]> {
    const rows = await this.prisma.designDecisionRevision.findMany({
      where: { repositoryId },
      orderBy: { seq: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      repositoryId: row.repositoryId,
      decisionId: row.decisionId,
      seq: row.seq,
      content: row.content,
      digest: row.digest,
      changeRequestId: row.changeRequestId,
      landedSha: row.landedSha,
      at: row.createdAt,
    }));
  }

  async imported(repositoryId: string, sha: string): Promise<boolean> {
    const row = await this.prisma.designDecisionImport.findUnique({
      where: { repositoryId_sha: { repositoryId, sha } },
    });
    return row !== null;
  }

  land(repositoryId: string, sha: string, files: readonly CrDecisionFile[]): Promise<number> {
    return this.prisma.$transaction(async (tx) => {
      const marked = await tx.designDecisionImport.createMany({
        data: [{ repositoryId, sha }],
        skipDuplicates: true,
      });
      if (marked.count === 0) return 0;
      const { count } = await tx.designDecisionRevision.createMany({
        data: files.map((file) => ({
          repositoryId,
          decisionId: file.decisionId,
          content: file.content,
          digest: sha256(file.content),
          changeRequestId: null,
          landedSha: sha,
          opId: `import:${sha}:${file.decisionId}`,
        })),
        skipDuplicates: true,
      });
      return count;
    });
  }
}
