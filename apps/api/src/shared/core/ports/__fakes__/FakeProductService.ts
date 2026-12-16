import type {
  CreateProductInput,
  UpdateProductInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { IProductService } from '../../../../organization/core/ports/ProductService.port.js';
import type { CascadeCounts, ListOpts, Page, Product, Project } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

export class FakeProductService implements IProductService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Product>> {
    return paginate([...this.store.products.values()], opts);
  }

  async findById(id: string): Promise<Product | null> {
    return this.store.products.get(id) ?? null;
  }

  async listChildren(id: string, opts?: ListOpts): Promise<Page<Project>> {
    const children = [...this.store.projects.values()].filter((p) => p.productId === id);
    return paginate(children, opts);
  }

  async create(input: CreateProductInput): Promise<Product> {
    if (!this.store.customers.has(input.customerId)) {
      throw new Error(`Parent Customer ${input.customerId} not found`);
    }
    const now = new Date();
    const product: Product = {
      id: fakeUuid(),
      customerId: input.customerId,
      name: input.name,
      description: input.description ?? null,
      settings: input.settings ?? {},
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.products.set(product.id, product);
    return product;
  }

  async update(id: string, patch: UpdateProductInput): Promise<Product> {
    const existing = this.store.products.get(id);
    if (!existing) throw new Error(`Product ${id} not found`);
    const updated: Product = {
      ...existing,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && { settings: patch.settings }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      updatedAt: new Date(),
    };
    this.store.products.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    if (!this.store.products.has(id)) throw new Error(`Product ${id} not found`);
    const projectIds = [...this.store.projects.values()]
      .filter((p) => p.productId === id)
      .map((p) => p.id);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => projectIds.includes(r.projectId))
      .map((r) => r.id);

    for (const repoId of repoIds) this.store.repositories.delete(repoId);
    for (const projectId of projectIds) this.store.projects.delete(projectId);

    for (const [aaId, aa] of this.store.activityAgents) {
      if (aa.repositoryId !== null && repoIds.includes(aa.repositoryId)) {
        this.store.activityAgents.delete(aaId);
      }
    }

    this.store.products.delete(id);
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    if (!this.store.products.has(id)) throw new Error(`Product ${id} not found`);
    const projectIds = [...this.store.projects.values()]
      .filter((p) => p.productId === id)
      .map((p) => p.id);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => projectIds.includes(r.projectId))
      .map((r) => r.id);

    const activityAgents = [...this.store.activityAgents.values()].filter(
      (aa) => aa.repositoryId !== null && repoIds.includes(aa.repositoryId),
    ).length;

    return {
      projects: projectIds.length,
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
