import type { Prisma, PrismaClient } from '@prisma/client';
import { inFlightChangeRequestSchema, workFilesSchema } from '@rogo/api-schemas';
import { z } from 'zod';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { OverlapSnapshot } from '../../../core/overlap-score/snapshot.js';
import type { IOverlapSnapshotStore } from '../../../core/ports/OverlapSnapshotStore.port.js';

const snapshotSchema = z.object({
  id: z.string(),
  repositoryId: z.string(),
  changeRequestId: z.string(),
  identity: inFlightChangeRequestSchema.shape.overlapIdentity.unwrap(),
  sources: inFlightChangeRequestSchema.shape.overlapSources.unwrap().unwrap(),
  codeMapVersion: z.string(),
  files: workFilesSchema.nullable(),
  extractorPolicy: z.string(),
  churn: z.object({
    asOf: z.string(),
    since: z.string(),
    expiresAt: z.string(),
    freshnessMs: z.number(),
    policy: z.literal('fixed-window-v1'),
  }),
});

type Client = Pick<PrismaClient, 'dispatchOverlapSnapshot'>;
export class PrismaOverlapSnapshotStore implements IOverlapSnapshotStore {
  constructor(private readonly db: Client) {}
  async get(id: string): Promise<OverlapSnapshot | null> {
    const row = await this.db.dispatchOverlapSnapshot.findUnique({ where: { id } });
    if (row === null) return null;
    const snapshot = snapshotSchema.parse(row.manifest);
    const { id: storedId, ...manifest } = snapshot;
    if (storedId !== id || sha256(canonicalJson(manifest)) !== id)
      throw new Error('Invalid overlap snapshot digest');
    return snapshot;
  }
  async save(snapshot: OverlapSnapshot, transaction?: unknown): Promise<void> {
    const db = transaction === undefined ? this.db : (transaction as Prisma.TransactionClient);
    const manifest = JSON.parse(canonicalJson(snapshot)) as Prisma.InputJsonValue;
    await db.dispatchOverlapSnapshot.createMany({
      data: [
        {
          id: snapshot.id,
          changeRequestId: snapshot.changeRequestId,
          repositoryId: snapshot.repositoryId,
          manifest,
        },
      ],
      skipDuplicates: true,
    });
    const old = await db.dispatchOverlapSnapshot.findUnique({ where: { id: snapshot.id } });
    if (old === null || canonicalJson(old.manifest) !== canonicalJson(snapshot))
      throw new Error('Immutable overlap snapshot conflict');
  }
  async removeForChangeRequest(changeRequestId: string): Promise<void> {
    await this.db.dispatchOverlapSnapshot.deleteMany({ where: { changeRequestId } });
  }
  async removeForRepository(repositoryId: string): Promise<void> {
    await this.db.dispatchOverlapSnapshot.deleteMany({ where: { repositoryId } });
  }
}
