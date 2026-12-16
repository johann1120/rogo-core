import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  CreateProjectInput,
  UpdateProjectInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type {
  CascadeCounts,
  ListOpts,
  Page,
  Project,
  Repository,
} from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import {
  mapProject,
  mapRepository,
} from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { IProjectService } from '../../../core/ports/ProjectService.port.js';

export class PrismaProjectService implements IProjectService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Project>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.project.findMany({
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapProject);
  }

  async findById(id: string): Promise<Project | null> {
    const row = await this.prisma.project.findUnique({ where: { id } });
    return row ? mapProject(row) : null;
  }

  async listChildren(id: string, opts: ListOpts = {}): Promise<Page<Repository>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.repository.findMany({
      where: { projectId: id },
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapRepository);
  }

  async create(input: CreateProjectInput): Promise<Project> {
    const data: Prisma.ProjectCreateInput = {
      product: { connect: { id: input.productId } },
      name: input.name,
      description: input.description ?? null,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    };
    const row = await this.prisma.project.create({ data });
    return mapProject(row);
  }

  async update(id: string, patch: UpdateProjectInput): Promise<Project> {
    const data: Prisma.ProjectUpdateInput = {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && {
        settings: patch.settings as Prisma.InputJsonValue,
      }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
    };
    const row = await this.prisma.project.update({ where: { id }, data });
    return mapProject(row);
  }

  async delete(id: string): Promise<void> {
    await this.prisma.project.delete({ where: { id } });
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    const repositories = await this.prisma.repository.findMany({
      where: { projectId: id },
      select: { id: true },
    });
    const repoIds = repositories.map((r) => r.id);

    const activityAgents = await this.prisma.activityAgent.count({
      where: { repositoryId: { in: repoIds } },
    });

    return {
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
