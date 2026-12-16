import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  CreateProductInput,
  UpdateProductInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  ListOpts,
  Page,
  Product,
  Project,
} from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapProduct, mapProject } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { IProductService } from '../../../core/ports/ProductService.port.js';

export class PrismaProductService implements IProductService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Product>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.product.findMany({
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapProduct);
  }

  async findById(id: string): Promise<Product | null> {
    const row = await this.prisma.product.findUnique({ where: { id } });
    return row ? mapProduct(row) : null;
  }

  async listChildren(id: string, opts: ListOpts = {}): Promise<Page<Project>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.project.findMany({
      where: { productId: id },
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapProject);
  }

  async create(input: CreateProductInput): Promise<Product> {
    const data: Prisma.ProductCreateInput = {
      customer: { connect: { id: input.customerId } },
      name: input.name,
      description: input.description ?? null,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    };
    const row = await this.prisma.product.create({ data });
    return mapProduct(row);
  }

  async update(id: string, patch: UpdateProductInput): Promise<Product> {
    const data: Prisma.ProductUpdateInput = {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && {
        settings: patch.settings as Prisma.InputJsonValue,
      }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
    };
    const row = await this.prisma.product.update({ where: { id }, data });
    return mapProduct(row);
  }

  async delete(id: string): Promise<void> {
    await this.prisma.product.delete({ where: { id } });
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    const projects = await this.prisma.project.findMany({
      where: { productId: id },
      select: { id: true },
    });
    const projectIds = projects.map((p) => p.id);

    const repositories = await this.prisma.repository.findMany({
      where: { projectId: { in: projectIds } },
      select: { id: true },
    });
    const repoIds = repositories.map((r) => r.id);

    const activityAgents = await this.prisma.activityAgent.count({
      where: { repositoryId: { in: repoIds } },
    });

    return {
      projects: projectIds.length,
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
