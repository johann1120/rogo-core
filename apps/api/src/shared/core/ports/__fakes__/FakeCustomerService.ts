import type {
  CreateCustomerInput,
  UpdateCustomerInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { ICustomerService } from '../../../../organization/core/ports/CustomerService.port.js';
import type { CascadeCounts, Customer, ListOpts, Page, Product } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

export class FakeCustomerService implements ICustomerService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Customer>> {
    return paginate([...this.store.customers.values()], opts);
  }

  async findById(id: string): Promise<Customer | null> {
    return this.store.customers.get(id) ?? null;
  }

  async listChildren(id: string, opts?: ListOpts): Promise<Page<Product>> {
    const children = [...this.store.products.values()].filter((p) => p.customerId === id);
    return paginate(children, opts);
  }

  async create(input: CreateCustomerInput): Promise<Customer> {
    if (!this.store.clients.has(input.clientId)) {
      throw new Error(`Parent Client ${input.clientId} not found`);
    }
    const now = new Date();
    const customer: Customer = {
      id: fakeUuid(),
      clientId: input.clientId,
      name: input.name,
      description: input.description ?? null,
      settings: input.settings ?? {},
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.customers.set(customer.id, customer);
    return customer;
  }

  async update(id: string, patch: UpdateCustomerInput): Promise<Customer> {
    const existing = this.store.customers.get(id);
    if (!existing) throw new Error(`Customer ${id} not found`);
    const updated: Customer = {
      ...existing,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && { settings: patch.settings }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      updatedAt: new Date(),
    };
    this.store.customers.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    if (!this.store.customers.has(id)) throw new Error(`Customer ${id} not found`);
    const productIds = [...this.store.products.values()]
      .filter((p) => p.customerId === id)
      .map((p) => p.id);
    const projectIds = [...this.store.projects.values()]
      .filter((p) => productIds.includes(p.productId))
      .map((p) => p.id);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => projectIds.includes(r.projectId))
      .map((r) => r.id);

    for (const repoId of repoIds) this.store.repositories.delete(repoId);
    for (const projectId of projectIds) this.store.projects.delete(projectId);
    for (const productId of productIds) this.store.products.delete(productId);

    for (const [aaId, aa] of this.store.activityAgents) {
      if (aa.customerId === id || (aa.repositoryId !== null && repoIds.includes(aa.repositoryId))) {
        this.store.activityAgents.delete(aaId);
      }
    }

    this.store.customers.delete(id);
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    if (!this.store.customers.has(id)) throw new Error(`Customer ${id} not found`);
    const productIds = [...this.store.products.values()]
      .filter((p) => p.customerId === id)
      .map((p) => p.id);
    const projectIds = [...this.store.projects.values()]
      .filter((p) => productIds.includes(p.productId))
      .map((p) => p.id);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => projectIds.includes(r.projectId))
      .map((r) => r.id);

    const activityAgents = [...this.store.activityAgents.values()].filter(
      (aa) =>
        aa.customerId === id || (aa.repositoryId !== null && repoIds.includes(aa.repositoryId)),
    ).length;

    return {
      products: productIds.length,
      projects: projectIds.length,
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
