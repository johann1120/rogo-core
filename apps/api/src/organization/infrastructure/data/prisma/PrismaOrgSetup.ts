import type { Prisma, PrismaClient } from '@prisma/client';
import type { OrgDeleteLevel, OrgLevel } from '@rogo/api-schemas';
import {
  assertAsPreviewed,
  type ClientEnsure,
  type CustomerEnsure,
  type IOrgSetup,
  type OrgDeletePreview,
  type OrgEdit,
  type OrgEdited,
  type OrgRemoval,
  orgNameTaken,
  orgSetupNotFound,
  type ProductEnsure,
} from '../../../core/ports/OrgSetup.port.js';

const LOCK = 'organization:setup';

type Tx = Prisma.TransactionClient;

const EDITED = { id: true, name: true, description: true, isActive: true } as const;

const REPOSITORIES_OF: Record<OrgDeleteLevel, (id: string) => Prisma.RepositoryWhereInput> = {
  client: (id) => ({ project: { product: { customer: { clientId: id } } } }),
  customer: (id) => ({ project: { product: { customerId: id } } }),
  product: (id) => ({ project: { productId: id } }),
  project: (id) => ({ projectId: id }),
  repository: (id) => ({ id }),
};

async function goesWithClient(tx: Tx, id: string) {
  const customer = { clientId: id };
  return {
    customers: await tx.customer.count({ where: customer }),
    products: await tx.product.count({ where: { customer } }),
    projects: await tx.project.count({ where: { product: { customer } } }),
    sites: await tx.site.count({ where: { removedAt: null, customer } }),
    grants: await tx.personGrant.count({
      where: {
        revokedAt: null,
        OR: [
          { clientId: id },
          { customer },
          { product: { customer } },
          { project: { product: { customer } } },
        ],
      },
    }),
  };
}
async function goesWithCustomer(tx: Tx, id: string) {
  const product = { customerId: id };
  return {
    customers: 0,
    products: await tx.product.count({ where: product }),
    projects: await tx.project.count({ where: { product } }),
    sites: await tx.site.count({ where: { removedAt: null, customerId: id } }),
    grants: await tx.personGrant.count({
      where: { revokedAt: null, OR: [{ customerId: id }, { product }, { project: { product } }] },
    }),
  };
}
async function goesWithProduct(tx: Tx, id: string) {
  const project = { productId: id };
  return {
    customers: 0,
    products: 0,
    projects: await tx.project.count({ where: project }),
    sites: 0,
    grants: await tx.personGrant.count({
      where: { revokedAt: null, OR: [{ productId: id }, { project }] },
    }),
  };
}
async function goesWithProject(tx: Tx, id: string) {
  const grants = await tx.personGrant.count({ where: { revokedAt: null, projectId: id } });
  return { customers: 0, products: 0, projects: 0, sites: 0, grants };
}
const ABOVE = {
  client: goesWithClient,
  customer: goesWithCustomer,
  product: goesWithProduct,
  project: goesWithProject,
  repository: () =>
    Promise.resolve({ customers: 0, products: 0, projects: 0, sites: 0, grants: 0 }),
} as const;

const NAMED: Record<OrgDeleteLevel, (tx: Tx, id: string) => Promise<{ name: string } | null>> = {
  client: (tx, id) => tx.client.findUnique({ where: { id } }),
  customer: (tx, id) => tx.customer.findUnique({ where: { id } }),
  product: (tx, id) => tx.product.findUnique({ where: { id } }),
  project: (tx, id) => tx.project.findUnique({ where: { id } }),
  repository: (tx, id) => tx.repository.findUnique({ where: { id } }),
};
const REMOVED: Record<OrgDeleteLevel, (tx: Tx, id: string) => Promise<unknown>> = {
  client: (tx, id) => tx.client.delete({ where: { id } }),
  customer: (tx, id) => tx.customer.delete({ where: { id } }),
  product: (tx, id) => tx.product.delete({ where: { id } }),
  project: (tx, id) => tx.project.delete({ where: { id } }),
  repository: (tx, id) => tx.repository.delete({ where: { id } }),
};

interface Change {
  name?: string;
  description?: string | null;
  isActive?: boolean;
}
type Edit = (tx: Tx, id: string, data: Change) => Promise<OrgEdited>;
const EDITS: Record<OrgLevel, Edit> = {
  client: (tx, id, data) => tx.client.update({ where: { id }, data, select: EDITED }),
  customer: (tx, id, data) => tx.customer.update({ where: { id }, data, select: EDITED }),
  product: (tx, id, data) => tx.product.update({ where: { id }, data, select: EDITED }),
  project: (tx, id, data) =>
    tx.project.update({
      where: { id },
      data: { ...data, version: { increment: 1 } },
      select: EDITED,
    }),
};

type Sibling = (tx: Tx, id: string, name: string) => Promise<{ id: string } | null>;
const SIBLINGS: Record<OrgLevel, Sibling> = {
  client: (tx, _id, name) => tx.client.findFirst({ where: { name } }),
  customer: async (tx, id, name) => {
    const { clientId } = await tx.customer.findUniqueOrThrow({ where: { id } });
    return tx.customer.findFirst({ where: { clientId, name } });
  },
  product: async (tx, id, name) => {
    const { customerId } = await tx.product.findUniqueOrThrow({ where: { id } });
    return tx.product.findFirst({ where: { customerId, name } });
  },
  project: async (tx, id, name) => {
    const { productId } = await tx.project.findUniqueOrThrow({ where: { id } });
    return tx.project.findFirst({ where: { productId, name } });
  },
};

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
  edit({ level, id, name, description, isActive }: OrgEdit) {
    return this.locked(async (tx) => {
      // eslint-disable-next-line security/detect-object-injection -- a level of the enum
      if ((await NAMED[level](tx, id)) === null) throw orgSetupNotFound(level);
      if (name !== undefined) {
        // eslint-disable-next-line security/detect-object-injection -- a level of the enum
        const taken = await SIBLINGS[level](tx, id, name);
        if (taken !== null && taken.id !== id) throw orgNameTaken(level, name);
      }
      // eslint-disable-next-line security/detect-object-injection -- a level of the enum
      return EDITS[level](tx, id, {
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(isActive !== undefined && { isActive }),
      });
    });
  }
  previewDelete(level: OrgDeleteLevel, id: string) {
    return this.db.$transaction((tx) => this.previewIn(tx, level, id));
  }
  remove({ level, id, ...approved }: OrgRemoval) {
    return this.locked(async (tx) => {
      assertAsPreviewed(await this.previewIn(tx, level, id), approved);
      // eslint-disable-next-line security/detect-object-injection -- a level of the enum
      await REMOVED[level](tx, id);
    });
  }
  private async previewIn(tx: Tx, level: OrgDeleteLevel, id: string): Promise<OrgDeletePreview> {
    // eslint-disable-next-line security/detect-object-injection -- a level of the enum
    const row = await NAMED[level](tx, id);
    if (row === null) throw orgSetupNotFound(level);
    // eslint-disable-next-line security/detect-object-injection -- a level of the enum
    const repository = REPOSITORIES_OF[level](id);
    // eslint-disable-next-line security/detect-object-injection -- a level of the enum
    const above = await ABOVE[level](tx, id);
    const ownAgents = {
      client: [{ clientId: id }, { customer: { clientId: id } }],
      customer: [{ customerId: id }],
      product: [],
      project: [],
      repository: [],
    } satisfies Record<OrgDeleteLevel, Prisma.ActivityAgentWhereInput[]>;
    return {
      name: row.name,
      goesWith: {
        ...above,
        repositories: level === 'repository' ? 0 : await tx.repository.count({ where: repository }),
        changeRequests: await tx.changeRequest.count({ where: { repository } }),
        activityAgents: await tx.activityAgent.count({
          where: {
            OR: [
              { repository },
              { changeRequest: { repository } },
              // eslint-disable-next-line security/detect-object-injection -- a level of the enum
              ...ownAgents[level],
            ],
          },
        }),
      },
    };
  }
  private locked<T>(change: (tx: Tx) => Promise<T>): Promise<T> {
    return this.db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${LOCK},0))::text`;
      return change(tx);
    });
  }
}
