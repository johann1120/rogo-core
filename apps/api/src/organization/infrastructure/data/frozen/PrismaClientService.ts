import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  CreateClientInput,
  UpdateClientInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  Client,
  Customer,
  ListOpts,
  Page,
} from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapClient, mapCustomer } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { IClientService } from '../../../core/ports/ClientService.port.js';

export class PrismaClientService implements IClientService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Client>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.client.findMany({
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapClient);
  }

  async findById(id: string): Promise<Client | null> {
    const row = await this.prisma.client.findUnique({ where: { id } });
    return row ? mapClient(row) : null;
  }

  async listChildren(id: string, opts: ListOpts = {}): Promise<Page<Customer>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.customer.findMany({
      where: { clientId: id },
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapCustomer);
  }

  async create(input: CreateClientInput): Promise<Client> {
    const data: Prisma.ClientCreateInput = {
      name: input.name,
      description: input.description ?? null,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    };
    const row = await this.prisma.client.create({ data });
    return mapClient(row);
  }

  async update(id: string, patch: UpdateClientInput): Promise<Client> {
    const data: Prisma.ClientUpdateInput = {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && {
        settings: patch.settings as Prisma.InputJsonValue,
      }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
    };
    const row = await this.prisma.client.update({ where: { id }, data });
    return mapClient(row);
  }

  async delete(id: string): Promise<void> {
    await this.prisma.client.delete({ where: { id } });
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    const customers = await this.prisma.customer.findMany({
      where: { clientId: id },
      select: { id: true },
    });
    const customerIds = customers.map((c) => c.id);

    const products = await this.prisma.product.findMany({
      where: { customerId: { in: customerIds } },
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
        OR: [
          { clientId: id },
          { customerId: { in: customerIds } },
          { repositoryId: { in: repoIds } },
        ],
      },
    });

    return {
      customers: customerIds.length,
      products: productIds.length,
      projects: projectIds.length,
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
