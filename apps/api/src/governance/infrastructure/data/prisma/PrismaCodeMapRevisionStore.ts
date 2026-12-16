import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  CodeMapRevision,
  ICodeMapRevisionStore,
} from '../../../core/code-map-driven-governance/CodeMapRevisionStore.port.js';

type RevisionDb = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

export class PrismaCodeMapRevisionStore implements ICodeMapRevisionStore {
  constructor(private readonly prisma: PrismaClient) {}

  async current(repositoryId: string, transaction?: unknown): Promise<CodeMapRevision | null> {
    const db = (transaction ?? this.prisma) as RevisionDb;
    const rows =
      transaction === undefined
        ? await db.$queryRaw<CodeMapRevision[]>`
          SELECT repository_id AS "repositoryId", version, updated_at AS "updatedAt"
          FROM governance.code_map_revisions WHERE repository_id = ${repositoryId}::uuid`
        : await db.$queryRaw<CodeMapRevision[]>`
          SELECT repository_id AS "repositoryId", version, updated_at AS "updatedAt"
          FROM governance.code_map_revisions WHERE repository_id = ${repositoryId}::uuid FOR SHARE`;
    return rows[0] ?? null;
  }

  async publish(
    repositoryId: string,
    version: string,
    expectedVersion: string | null,
    transaction?: unknown,
  ): Promise<boolean> {
    const db = (transaction ?? this.prisma) as RevisionDb;
    if (expectedVersion === null) {
      const rows = await db.$queryRaw<{ version: string }[]>`
        INSERT INTO governance.code_map_revisions (repository_id, version, updated_at)
        VALUES (${repositoryId}::uuid, ${version}, NOW())
        ON CONFLICT (repository_id) DO UPDATE SET version = EXCLUDED.version
          WHERE governance.code_map_revisions.version = EXCLUDED.version
        RETURNING version`;
      return rows.length === 1;
    }
    const changed = await db.$executeRaw`
      UPDATE governance.code_map_revisions
      SET updated_at = CASE WHEN version = ${version} THEN updated_at ELSE NOW() END,
        version = ${version}
      WHERE repository_id = ${repositoryId}::uuid
        AND (version = ${expectedVersion} OR version = ${version})`;
    return changed === 1;
  }

  async remove(repositoryId: string): Promise<void> {
    await this.prisma.$executeRaw`
      DELETE FROM governance.code_map_revisions WHERE repository_id = ${repositoryId}::uuid`;
  }
}
