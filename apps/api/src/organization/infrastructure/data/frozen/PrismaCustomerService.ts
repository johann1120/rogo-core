import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  CreateCustomerInput,
  UpdateCustomerInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  Customer,
  ListOpts,
  Page,
  Product,
} from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapCustomer, mapProduct } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { ICustomerService } from '../../../core/ports/CustomerService.port.js';

export class PrismaCustomerService implements ICustomerService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Customer>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.customer.findMany({
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapCustomer);
  }

  async findById(id: string): Promise<Customer | null> {
    const row = await this.prisma.customer.findUnique({ where: { id } });
    return row ? mapCustomer(row) : null;
  }

  async listChildren(id: string, opts: ListOpts = {}): Promise<Page<Product>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.product.findMany({
      where: { customerId: id },
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapProduct);
  }

  async create(input: CreateCustomerInput): Promise<Customer> {
    const data: Prisma.CustomerCreateInput = {
      client: { connect: { id: input.clientId } },
      name: input.name,
      description: input.description ?? null,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    };
    const row = await this.prisma.customer.create({ data });
    return mapCustomer(row);
  }

  async update(id: string, patch: UpdateCustomerInput): Promise<Customer> {
    const data: Prisma.CustomerUpdateInput = {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && {
        settings: patch.settings as Prisma.InputJsonValue,
      }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
    };
    const row = await this.prisma.customer.update({ where: { id }, data });
    return mapCustomer(row);
  }

  async delete(id: string): Promise<void> {
    await this.prisma.customer.delete({ where: { id } });
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    const products = await this.prisma.product.findMany({
      where: { customerId: id },
      select: { id: true },
    });
    const productIds = products.map((p) => p.id);

    const projects = await this.prisma.project.findMany({
      where: { productId: { in: productIds } },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);

    const repositories = await this.prisma.repository.findMany({
      where: { projectId: { in: projectIds } },
      select: { id: true },
    });
    const repoIds = repositories.map((r) => r.id);

    const activityAgents = await this.prisma.activityAgent.count({
      where: {
        OR: [{ customerId: id }, { repositoryId: { in: repoIds } }],
      },
    });

    return {
      products: productIds.length,
      projects: projectIds.length,
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
