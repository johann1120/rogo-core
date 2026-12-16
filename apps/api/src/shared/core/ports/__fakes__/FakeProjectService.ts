import type {
  CreateProjectInput,
  UpdateProjectInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { IProjectService } from '../../../../organization/core/ports/ProjectService.port.js';
import type { CascadeCounts, ListOpts, Page, Project, Repository } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

export class FakeProjectService implements IProjectService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Project>> {
    return paginate([...this.store.projects.values()], opts);
  }

  async findById(id: string): Promise<Project | null> {
    return this.store.projects.get(id) ?? null;
  }

  async listChildren(id: string, opts?: ListOpts): Promise<Page<Repository>> {
    const children = [...this.store.repositories.values()].filter((r) => r.projectId === id);
    return paginate(children, opts);
  }

  async create(input: CreateProjectInput): Promise<Project> {
    if (!this.store.products.has(input.productId)) {
      throw new Error(`Parent Product ${input.productId} not found`);
    }
    const now = new Date();
    const project: Project = {
      id: fakeUuid(),
      productId: input.productId,
      name: input.name,
      description: input.description ?? null,
      settings: input.settings ?? {},
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.projects.set(project.id, project);
    return project;
  }

  async update(id: string, patch: UpdateProjectInput): Promise<Project> {
    const existing = this.store.projects.get(id);
    if (!existing) throw new Error(`Project ${id} not found`);
    const updated: Project = {
      ...existing,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && { settings: patch.settings }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      updatedAt: new Date(),
    };
    this.store.projects.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    if (!this.store.projects.has(id)) throw new Error(`Project ${id} not found`);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => r.projectId === id)
      .map((r) => r.id);

    for (const repoId of repoIds) this.store.repositories.delete(repoId);

    for (const [aaId, aa] of this.store.activityAgents) {
      if (aa.repositoryId !== null && repoIds.includes(aa.repositoryId)) {
        this.store.activityAgents.delete(aaId);
      }
    }

    this.store.projects.delete(id);
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    if (!this.store.projects.has(id)) throw new Error(`Project ${id} not found`);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => r.projectId === id)
      .map((r) => r.id);
    const activityAgents = [...this.store.activityAgents.values()].filter(
      (aa) => aa.repositoryId !== null && repoIds.includes(aa.repositoryId),
    ).length;
    return {
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
