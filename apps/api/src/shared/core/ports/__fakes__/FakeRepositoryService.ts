import { githubRepoUrls } from '../../../../change-requests/core/domain/github.js';
import type {
  CreateRepositoryInput,
  UpdateRepositoryInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { IRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import type { ListOpts, Page, Repository } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

export class FakeRepositoryService implements IRepositoryService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Repository>> {
    return paginate([...this.store.repositories.values()], opts);
  }

  async findById(id: string): Promise<Repository | null> {
    return this.store.repositories.get(id) ?? null;
  }

  async findByGithubFullName(fullName: string): Promise<Repository | null> {
    const wanted = new Set(githubRepoUrls(fullName).map((u) => u.toLowerCase()));
    for (const repo of this.store.repositories.values()) {
      if (wanted.has(repo.repoUrl.toLowerCase())) return repo;
    }
    return null;
  }

  async create(input: CreateRepositoryInput): Promise<Repository> {
    if (!this.store.projects.has(input.projectId)) {
      throw new Error(`Parent Project ${input.projectId} not found`);
    }
    const now = new Date();
    const repo: Repository = {
      id: fakeUuid(),
      projectId: input.projectId,
      name: input.name,
      description: input.description ?? null,
      repoUrl: input.repoUrl,
      defaultBranch: input.defaultBranch ?? 'develop',
      clonePath: input.clonePath ?? null,
      settings: input.settings ?? {},
      allowDirectMerge: input.allowDirectMerge ?? true,
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.repositories.set(repo.id, repo);
    return repo;
  }

  async update(id: string, patch: UpdateRepositoryInput): Promise<Repository> {
    const existing = this.store.repositories.get(id);
    if (!existing) throw new Error(`Repository ${id} not found`);
    const updated: Repository = {
      ...existing,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.repoUrl !== undefined && { repoUrl: patch.repoUrl }),
      ...(patch.defaultBranch !== undefined && { defaultBranch: patch.defaultBranch }),
      ...(patch.clonePath !== undefined && { clonePath: patch.clonePath }),
      ...(patch.settings !== undefined && { settings: patch.settings }),
      ...(patch.allowDirectMerge !== undefined && { allowDirectMerge: patch.allowDirectMerge }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      updatedAt: new Date(),
    };
    this.store.repositories.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    if (!this.store.repositories.has(id)) throw new Error(`Repository ${id} not found`);
    for (const [aaId, aa] of this.store.activityAgents) {
      if (aa.repositoryId === id) this.store.activityAgents.delete(aaId);
    }
    this.store.repositories.delete(id);
  }
}
