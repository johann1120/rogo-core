import { randomUUID } from 'node:crypto';
import type { OrgDeleteLevel, OrgGoesWith, OrgLevel } from '@rogo/api-schemas';
import type { InMemoryStore } from '../../../../shared/core/ports/__fakes__/store.js';
import {
  assertAsPreviewed,
  type ClientEnsure,
  type CustomerEnsure,
  type IOrgSetup,
  type OrgDeletePreview,
  type OrgEdit,
  type OrgEdited,
  type OrgRemoval,
  orgNameTaken,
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

interface Node {
  id: string;
  name: string;
  description: string | null;
  isActive: boolean;
}
type Store = Pick<
  InMemoryStore,
  | 'clients'
  | 'customers'
  | 'products'
  | 'projects'
  | 'repositories'
  | 'changeRequests'
  | 'activityAgents'
>;

export class InMemoryOrgSetup implements IOrgSetup {
  private tail: Promise<unknown> = Promise.resolve();
  constructor(private readonly store: Store) {}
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
  edit({ level, id, name, description, isActive }: OrgEdit): Promise<OrgEdited> {
    return this.serial(() => {
      const node = this.levels(level).get(id);
      if (node === undefined) throw orgSetupNotFound(level);
      const parent = this.parentOf(level, id);
      const taken = [...this.levels(level).values()].some(
        (other) =>
          other.id !== id && other.name === name && this.parentOf(level, other.id) === parent,
      );
      if (name !== undefined && taken) throw orgNameTaken(level, name);
      const edited = {
        ...node,
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(isActive !== undefined && { isActive }),
      };
      this.levels(level).set(id, edited);
      return {
        id,
        name: edited.name,
        description: edited.description,
        isActive: edited.isActive,
      };
    });
  }
  previewDelete(level: OrgDeleteLevel, id: string): Promise<OrgDeletePreview> {
    return this.serial(() => this.previewIn(level, id));
  }
  remove({ level, id, ...approved }: OrgRemoval): Promise<void> {
    return this.serial(() => {
      assertAsPreviewed(this.previewIn(level, id), approved);
      const gone = this.under(level, id);
      for (const row of gone.changeRequests) this.store.changeRequests.delete(row);
      for (const row of gone.activityAgents) this.store.activityAgents.delete(row);
      for (const row of gone.repositories) this.store.repositories.delete(row);
      for (const row of gone.projects) this.store.projects.delete(row);
      for (const row of gone.products) this.store.products.delete(row);
      for (const row of gone.customers) this.store.customers.delete(row);
      this.levels(level).delete(id);
    });
  }
  private levels(level: OrgDeleteLevel): Map<string, Node> {
    const maps = new Map<string, unknown>([
      ['client', this.store.clients],
      ['customer', this.store.customers],
      ['product', this.store.products],
      ['project', this.store.projects],
      ['repository', this.store.repositories],
    ]);
    return maps.get(level) as Map<string, Node>;
  }
  private parentOf(level: OrgLevel, id: string): string | null {
    if (level === 'customer') return this.store.customers.get(id)?.clientId ?? null;
    if (level === 'product') return this.store.products.get(id)?.customerId ?? null;
    return level === 'project' ? (this.store.projects.get(id)?.productId ?? null) : null;
  }
  private under(level: OrgDeleteLevel, id: string) {
    const idsOf = <T extends { id: string }>(rows: Map<string, T>, keep: (row: T) => boolean) =>
      new Set([...rows.values()].filter((row) => keep(row)).map((row) => row.id));
    const at = (own: OrgDeleteLevel) => (level === own ? id : null);
    const customers = idsOf(this.store.customers, (c) => c.clientId === at('client'));
    const products = idsOf(
      this.store.products,
      (p) => customers.has(p.customerId) || p.customerId === at('customer'),
    );
    const projects = idsOf(
      this.store.projects,
      (p) => products.has(p.productId) || p.productId === at('product'),
    );
    const repositories = idsOf(
      this.store.repositories,
      (r) => projects.has(r.projectId) || r.projectId === at('project'),
    );
    const within = (repositoryId: string | null | undefined) =>
      repositoryId != null && (repositories.has(repositoryId) || repositoryId === at('repository'));
    const changeRequests = idsOf(this.store.changeRequests, (cr) => within(cr.repositoryId));
    const scopes = new Set([...customers, ...repositories, ...changeRequests, id]);
    const activityAgents = idsOf(
      this.store.activityAgents,
      (row) => row.scopeId != null && scopes.has(row.scopeId),
    );
    return { customers, products, projects, repositories, changeRequests, activityAgents };
  }
  private previewIn(level: OrgDeleteLevel, id: string): OrgDeletePreview {
    const node = this.levels(level).get(id);
    if (node === undefined) throw orgSetupNotFound(level);
    const under = this.under(level, id);
    const goesWith: OrgGoesWith = {
      customers: under.customers.size,
      products: under.products.size,
      projects: under.projects.size,
      repositories: under.repositories.size,
      changeRequests: under.changeRequests.size,
      activityAgents: under.activityAgents.size,
      sites: 0,
      grants: 0,
    };
    return { name: node.name, goesWith };
  }
  private serial<T>(change: () => T): Promise<T> {
    const result = this.tail.then(change);
    this.tail = result.catch(() => null);
    return result;
  }
}
