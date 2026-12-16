import type { Prisma, PrismaClient } from '@prisma/client';
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import {
  type IOrgWrites,
  OrgWriteError,
  type ProjectCreate,
  type ProjectRename,
  type WrittenProject,
} from '../../../core/ports/OrgWrites.port.js';

export class PrismaOrgWrites implements IOrgWrites {
  constructor(private readonly db: Pick<PrismaClient, '$transaction'>) {}
  createProject(input: ProjectCreate) {
    return this.write('create', input, async (tx) => {
      const product = await tx.product.findFirst({
        where: { id: input.productId, customerId: input.customerId },
      });
      if (product === null) throw new OrgWriteError('NOT_FOUND', 'Product not found');
      if (
        (await tx.project.findUnique({
          where: { productId_name: { productId: input.productId, name: input.name } },
        })) !== null
      )
        throw new OrgWriteError('NAME_TAKEN', 'Project name is already used');
      const row = await tx.project.create({
        data: { productId: input.productId, name: input.name },
      });
      return {
        id: row.id,
        customerId: input.customerId,
        productId: row.productId,
        name: row.name,
        version: row.version,
      };
    });
  }
  renameProject(input: ProjectRename) {
    return this.write('rename', input, async (tx) => {
      const row = await tx.project.findFirst({
        where: { id: input.projectId, product: { customerId: input.customerId } },
      });
      if (row === null) throw new OrgWriteError('NOT_FOUND', 'Project not found');
      if (row.version !== input.baseVersion) throw new OrgWriteError('STALE', 'Project changed');
      const conflict = await tx.project.findUnique({
        where: { productId_name: { productId: row.productId, name: input.name } },
      });
      if (conflict !== null && conflict.id !== row.id)
        throw new OrgWriteError('NAME_TAKEN', 'Project name is already used');
      const updated = await tx.project.update({
        where: { id: row.id },
        data: { name: input.name, version: { increment: 1 } },
      });
      return {
        id: updated.id,
        customerId: input.customerId,
        productId: updated.productId,
        name: updated.name,
        version: updated.version,
      };
    });
  }
  private write(
    command: string,
    input: ProjectCreate | ProjectRename,
    change: (tx: Prisma.TransactionClient) => Promise<WrittenProject>,
  ): Promise<WrittenProject> {
    const lockKey = `organization:${input.customerId}`;
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey},0))::text`;
      const payloadDigest = sha256(canonicalJson({ command, input }));
      const receipt = await tx.projectWriteReceipt.findUnique({
        where: { customerId_opId: { customerId: input.customerId, opId: input.opId } },
      });
      if (receipt !== null) {
        if (receipt.payloadDigest !== payloadDigest)
          throw new OrgWriteError(
            'OP_MISMATCH',
            'Operation id was used with another project write',
          );
        return receipt.answer as unknown as WrittenProject;
      }
      const answer = await change(tx);
      await tx.projectWriteReceipt.create({
        data: {
          customerId: input.customerId,
          opId: input.opId,
          payloadDigest,
          answer: { ...answer },
        },
      });
      return answer;
    });
  }
}
