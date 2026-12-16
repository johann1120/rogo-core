import type { ScopeContext } from '../../../../change-requests/core/domain/workflow.js';
import type { IScopeContextResolver } from '../../../../change-requests/core/ports/ScopeContextResolver.port.js';
import { ChangeRequestNotFoundError } from '../../domain/errors.js';

import type { InMemoryStore } from './store.js';

export class FakeScopeContextResolver implements IScopeContextResolver {
  constructor(private readonly store: InMemoryStore) {}

  async resolve(crId: string): Promise<ScopeContext> {
    const cr = this.store.changeRequests.get(crId);
    if (!cr) throw new ChangeRequestNotFoundError(crId);

    const repo = this.store.repositories.get(cr.repositoryId);
    if (!repo) throw new Error(`Repository ${cr.repositoryId} not found for CR ${crId}`);
    const project = this.store.projects.get(repo.projectId);
    if (!project) throw new Error(`Project ${repo.projectId} not found`);
    const product = this.store.products.get(project.productId);
    if (!product) throw new Error(`Product ${project.productId} not found`);
    const customer = this.store.customers.get(product.customerId);
    if (!customer) throw new Error(`Customer ${product.customerId} not found`);
    const client = this.store.clients.get(customer.clientId);
    if (!client) throw new Error(`Client ${customer.clientId} not found`);

    return {
      changeRequestId: crId,
      repositoryId: cr.repositoryId,
      repositoryName: repo.name,
      projectId: project.id,
      projectName: project.name,
      productId: product.id,
      productName: product.name,
      customerId: customer.id,
      customerName: customer.name,
      clientId: customer.clientId,
      clientName: client.name,
    };
  }
}
