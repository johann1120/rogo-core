import type {
  CreateClientInput,
  UpdateClientInput,
} from '../../../../change-requests/core/domain/inputs.js';
import type { IClientService } from '../../../../organization/core/ports/ClientService.port.js';
import type { CascadeCounts, Client, Customer, ListOpts, Page } from '../../domain/types.js';

import { fakeUuid, type InMemoryStore, paginate } from './store.js';

export class FakeClientService implements IClientService {
  constructor(private readonly store: InMemoryStore) {}

  async list(opts?: ListOpts): Promise<Page<Client>> {
    return paginate([...this.store.clients.values()], opts);
  }

  async findById(id: string): Promise<Client | null> {
    return this.store.clients.get(id) ?? null;
  }

  async listChildren(id: string, opts?: ListOpts): Promise<Page<Customer>> {
    const children = [...this.store.customers.values()].filter((c) => c.clientId === id);
    return paginate(children, opts);
  }

  async create(input: CreateClientInput): Promise<Client> {
    const now = new Date();
    const client: Client = {
      id: fakeUuid(),
      name: input.name,
      description: input.description ?? null,
      settings: input.settings ?? {},
      isActive: input.isActive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.clients.set(client.id, client);
    return client;
  }

  async update(id: string, patch: UpdateClientInput): Promise<Client> {
    const existing = this.store.clients.get(id);
    if (!existing) throw new Error(`Client ${id} not found`);
    const updated: Client = {
      ...existing,
      ...(patch.name !== undefined && { name: patch.name }),
      ...(patch.description !== undefined && { description: patch.description }),
      ...(patch.settings !== undefined && { settings: patch.settings }),
      ...(patch.isActive !== undefined && { isActive: patch.isActive }),
      updatedAt: new Date(),
    };
    this.store.clients.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<void> {
    if (!this.store.clients.has(id)) throw new Error(`Client ${id} not found`);
    // Cascade through descendants.
    const customerIds = [...this.store.customers.values()]
      .filter((c) => c.clientId === id)
      .map((c) => c.id);
    const productIds = [...this.store.products.values()]
      .filter((p) => customerIds.includes(p.customerId))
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
    for (const customerId of customerIds) this.store.customers.delete(customerId);

    // Scope-chain assignments owned by anything in the subtree.
    for (const [aaId, aa] of this.store.activityAgents) {
      if (
        aa.clientId === id ||
        (aa.customerId !== null && customerIds.includes(aa.customerId)) ||
        (aa.repositoryId !== null && repoIds.includes(aa.repositoryId))
      ) {
        this.store.activityAgents.delete(aaId);
      }
    }

    this.store.clients.delete(id);
  }

  async previewDelete(id: string): Promise<CascadeCounts> {
    if (!this.store.clients.has(id)) throw new Error(`Client ${id} not found`);
    const customerIds = [...this.store.customers.values()]
      .filter((c) => c.clientId === id)
      .map((c) => c.id);
    const productIds = [...this.store.products.values()]
      .filter((p) => customerIds.includes(p.customerId))
      .map((p) => p.id);
    const projectIds = [...this.store.projects.values()]
      .filter((p) => productIds.includes(p.productId))
      .map((p) => p.id);
    const repoIds = [...this.store.repositories.values()]
      .filter((r) => projectIds.includes(r.projectId))
      .map((r) => r.id);

    const activityAgents = [...this.store.activityAgents.values()].filter(
      (aa) =>
        aa.clientId === id ||
        (aa.customerId !== null && customerIds.includes(aa.customerId)) ||
        (aa.repositoryId !== null && repoIds.includes(aa.repositoryId)),
    ).length;

    return {
      customers: customerIds.length,
      products: productIds.length,
      projects: projectIds.length,
      repositories: repoIds.length,
      activityAgents,
    };
  }
}
