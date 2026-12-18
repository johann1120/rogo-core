import { randomUUID } from 'node:crypto';
import type { InMemoryStore } from '../../../../shared/core/ports/__fakes__/store.js';
import {
  type ClientEnsure,
  type CustomerEnsure,
  type IOrgSetup,
  type OrgNode,
  orgSetupNotFound,
  type ProductEnsure,
} from '../OrgSetup.port.js';

function row(name: string) {
  const now = new Date();
  return {
    id: randomUUID(),
    name,
    description: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  };
}

export class InMemoryOrgSetup implements IOrgSetup {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly store: Pick<InMemoryStore, 'clients' | 'customers' | 'products'>) {}
  ensureClient(input: ClientEnsure) {
    return this.serial(() => {
      const found = [...this.store.clients.values()].find((c) => c.name === input.name);
      if (found) return { id: found.id, name: found.name, created: false };
      const client = row(input.name);
      this.store.clients.set(client.id, client);
      return { id: client.id, name: client.name, created: true };
    });
  }
  ensureCustomer(input: CustomerEnsure) {
    return this.serial(() => {
      if (!this.store.clients.has(input.clientId)) throw orgSetupNotFound('Client');
      const found = [...this.store.customers.values()].find(
        (c) => c.clientId === input.clientId && c.name === input.name,
      );
      if (found) return { id: found.id, name: found.name, created: false };
      const customer = { ...row(input.name), clientId: input.clientId };
      this.store.customers.set(customer.id, customer);
      return { id: customer.id, name: customer.name, created: true };
    });
  }
  ensureProduct(input: ProductEnsure) {
    return this.serial(() => {
      if (!this.store.customers.has(input.customerId)) throw orgSetupNotFound('Customer');
      const found = [...this.store.products.values()].find(
        (p) => p.customerId === input.customerId && p.name === input.name,
      );
      if (found) return { id: found.id, name: found.name, created: false };
      const product = { ...row(input.name), customerId: input.customerId };
      this.store.products.set(product.id, product);
      return { id: product.id, name: product.name, created: true };
    });
  }
  private serial(change: () => OrgNode): Promise<OrgNode> {
    const result = this.tail.then(change);
    this.tail = result.catch(() => null);
    return result;
  }
}
