import type { Prisma, PrismaClient } from '@prisma/client';
import { githubRepoUrls } from '../../../../change-requests/core/domain/github.js';
import type {
  CreateRepositoryInput,
  UpdateRepositoryInput,
} from '../../../../change-requests/core/domain/inputs.js';
import { composeClonePath } from '../../../../shared/core/domain/slug.js';
import type { ListOpts, Page, Repository } from '../../../../shared/core/domain/types.js';
import { materialise, resolveLimit } from '../../../../shared/infrastructure/data/prisma/cursor.js';
import { mapRepository } from '../../../../shared/infrastructure/data/prisma/mappers.js';
import type { IRepositoryService } from '../../../core/ports/RepositoryService.port.js';

export class PrismaRepositoryService implements IRepositoryService {
  constructor(private readonly prisma: PrismaClient) {}

  async list(opts: ListOpts = {}): Promise<Page<Repository>> {
    const limit = resolveLimit(opts);
    const rows = await this.prisma.repository.findMany({
      take: limit + 1,
      orderBy: { id: 'asc' },
      ...(opts.cursor !== undefined && { skip: 1, cursor: { id: opts.cursor } }),
    });
    return materialise(rows, limit, 'id', mapRepository);
  }

  async findById(id: string): Promise<Repository | null> {
    const row = await this.prisma.repository.findUnique({ where: { id } });
    return row ? mapRepository(row) : null;
  }

  async findByGithubFullName(fullName: string): Promise<Repository | null> {
    const row = await this.prisma.repository.findFirst({
      where: {
        OR: githubRepoUrls(fullName).map((repoUrl) => ({
          repoUrl: { equals: repoUrl, mode: 'insensitive' },
        })),
      },
    });
    return row ? mapRepository(row) : null;
  }

  async create(input: CreateRepositoryInput): Promise<Repository> {
    // Compute the human-readable clone root once, at creation, and store it.
    // Everything on-disk derives from this — no place recomputes a formula.
    // An explicit input.clonePath wins; otherwise mirror the org tree as
    // <customer>/<product>/_repos/<repo>.
    const clonePath = input.clonePath ?? (await this.composeClonePath(input.projectId, input.name));
    const data: Prisma.RepositoryCreateInput = {
      project: { connect: { id: input.projectId } },
      name: input.name,
      description: input.description ?? null,
      repoUrl: input.repoUrl,
      ...(input.defaultBranch !== undefined && { defaultBranch: input.defaultBranch }),
      clonePath,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
      ...(input.allowDirectMerge !== undefined && { allowDirectMerge: input.allowDirectMerge }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
    };
    const row = await this.prisma.repository.create({ data });
    return mapRepository(row);
  }

  // Walk repo → project → product → customer to build the relative clone root.
  // Returns null if the parent chain is somehow missing (defensive — the FK
  // guarantees it exists), letting the git layer fall back to a repoId path.
  private async composeClonePath(projectId: string, repoName: string): Promise<string | null> {
    const proj = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { product: { select: { name: true, customer: { select: { name: true } } } } },
    });
    if (!proj) return null;
    return composeClonePath(proj.product.customer.name, proj.product.name, repoName);
  }

  async update(id: string, patch: UpdateRepositoryInput): Promise<Repository> {
    const data: Prisma.RepositoryUpdateInput = {
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.repoUrl !== undefined && { repoUrl: patch.repoUrl }),
      ...(patch.defaultBranch !== undefined && { defaultBranch: patch.defaultBranch }),
      ...(patch.clonePath !== undefined && { clonePath: patch.clonePath }),
      ...(patch.settings !== undefined && {
        settings: patch.settings as Prisma.InputJsonValue,
      }),
      ...(patch.allowDirectMerge !== undefined && { allowDirectMerge: patch.allowDirectMerge }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
    };
    const row = await this.prisma.repository.update({ where: { id }, data });
    return mapRepository(row);
  }

  async delete(id: string): Promise<void> {
    await this.prisma.repository.delete({ where: { id } });
  }
}
