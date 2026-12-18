import type { Prisma, PrismaClient } from '@prisma/client';
import {
  type ClientEnsure,
  type CustomerEnsure,
  type IOrgSetup,
  type OrgNode,
  orgSetupNotFound,
  type ProductEnsure,
} from '../../../core/ports/OrgSetup.port.js';

const LOCK = 'organization:setup';

export class PrismaOrgSetup implements IOrgSetup {
  constructor(private readonly db: Pick<PrismaClient, '$transaction'>) {}
  ensureClient(input: ClientEnsure) {
    return this.locked(async (tx) => {
      const found = await tx.client.findFirst({ where: { name: input.name } });
      if (found) return { id: found.id, name: found.name, created: false };
      const row = await tx.client.create({ data: { name: input.name } });
      return { id: row.id, name: row.name, created: true };
    });
  }
  ensureCustomer(input: CustomerEnsure) {
    return this.locked(async (tx) => {
      if ((await tx.client.findUnique({ where: { id: input.clientId } })) === null)
        throw orgSetupNotFound('Client');
      const found = await tx.customer.findFirst({
        where: { clientId: input.clientId, name: input.name },
      });
      if (found) return { id: found.id, name: found.name, created: false };
      const row = await tx.customer.create({
        data: { clientId: input.clientId, name: input.name },
      });
      return { id: row.id, name: row.name, created: true };
    });
  }
  ensureProduct(input: ProductEnsure) {
    return this.locked(async (tx) => {
      if ((await tx.customer.findUnique({ where: { id: input.customerId } })) === null)
        throw orgSetupNotFound('Customer');
      const found = await tx.product.findFirst({
        where: { customerId: input.customerId, name: input.name },
      });
      if (found) return { id: found.id, name: found.name, created: false };
      const row = await tx.product.create({
        data: { customerId: input.customerId, name: input.name },
      });
      return { id: row.id, name: row.name, created: true };
    });
  }
  private locked(change: (tx: Prisma.TransactionClient) => Promise<OrgNode>): Promise<OrgNode> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${LOCK},0))::text`;
      return change(tx);
    });
  }
}
