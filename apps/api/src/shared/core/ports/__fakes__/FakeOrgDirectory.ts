import { covers, type GrantPlace, type Place } from '../../domain/permission.js';
// The org directory in memory. Keeps its own org tree, handed to it whole, so
// a test names exactly the clients, customers, products, projects and
// repositories it means; the integration harness builds one from its seed.
//
// A product, project or repository marked `isActive: false` is one the
// pickers no longer offer: left out of every read but the two that name
// ownership, `customerOfRepository` and `repositoryIdsOf` — as in Prisma.

import type {
  IOrgDirectory,
  LocatedRepository,
  OrgClient,
  OrgCustomer,
  OrgPlaceKind,
  OrgProduct,
  OrgProject,
  OrgRepository,
  VisibleOrgIds,
} from '../../../../organization/core/ports/OrgDirectory.port.js';

// Absent: active.
interface Deactivatable {
  isActive?: boolean;
}

export interface FakeOrgTree {
  clients: OrgClient[];
  customers: OrgCustomer[];
  products: (Omit<OrgProduct, 'projects'> &
    Deactivatable & { projects: (OrgProject & Deactivatable)[] })[];
  repositories: (OrgRepository & Deactivatable)[];
}

function byName<T extends { name: string }>(rows: T[]): T[] {
  return rows.toSorted((a, b) => a.name.localeCompare(b.name));
}

function active<T extends Deactivatable>(rows: T[]): T[] {
  return rows.filter((row) => row.isActive !== false);
}

export class FakeOrgDirectory implements IOrgDirectory {
  constructor(readonly tree: FakeOrgTree) {}

  async visibleIds(places: readonly GrantPlace[], customerId?: string): Promise<VisibleOrgIds> {
    const matches = (target: Place) =>
      (customerId === undefined || target.customerId === customerId) &&
      places.some((place) => covers(place, target));
    const customerIds = this.tree.customers
      .filter(({ id, clientId }) => matches({ customerId: id, clientId }))
      .map(({ id }) => id);
    const projects = this.tree.products.flatMap((product) => {
      const target = this.productPlace(product);
      return product.projects
        .filter(({ id }) => matches({ ...target, projectId: id }))
        .map(({ id }) => ({ id, customerId: product.customerId }));
    });
    const projectIds = new Set(projects.map(({ id }) => id));
    const repositoryIds = this.tree.repositories
      .filter(({ projectId }) => projectIds.has(projectId))
      .map(({ id }) => id);
    return { customerIds, projects, repositoryIds };
  }

  private productPlace(product: Pick<OrgProduct, 'id' | 'customerId'>): Place {
    const customer = this.tree.customers.find((c) => c.id === product.customerId);
    return {
      customerId: product.customerId,
      productId: product.id,
      ...(customer && { clientId: customer.clientId }),
    };
  }

  async placeOf(kind: OrgPlaceKind, id: string): Promise<Place | null> {
    if (kind === 'customer') {
      const customer = await this.customer(id);
      return customer && { clientId: customer.clientId, customerId: id };
    }
    const match =
      kind === 'repository' ? this.tree.repositories.find((r) => r.id === id)?.projectId : id;
    const product = this.tree.products.find((p) =>
      kind === 'product' ? p.id === match : p.projects.some((project) => project.id === match),
    );
    if (!product) return null;
    return {
      ...this.productPlace(product),
      ...(kind !== 'product' && match !== undefined && { projectId: match }),
    };
  }

  async repositoriesIn(
    places: readonly GrantPlace[],
    customerId?: string,
  ): Promise<LocatedRepository[]> {
    const rows: LocatedRepository[] = [];
    for (const product of active(this.tree.products)) {
      if (customerId !== undefined && product.customerId !== customerId) continue;
      for (const project of active(product.projects)) {
        const target = await this.placeOf('project', project.id);
        if (!target || !places.some((place) => covers(place, target))) continue;
        for (const repo of await this.repositories([project.id]))
          rows.push({ ...repo, customerId: product.customerId });
      }
    }
    return byName(rows);
  }

  async clients(places?: readonly GrantPlace[]): Promise<OrgClient[]> {
    const named: OrgClient[] = [];
    const parents: OrgClient[] = [];
    for (const client of this.tree.clients) {
      if (
        places === undefined ||
        places.some((p) => p.kind === 'everything' || (p.kind === 'client' && p.id === client.id))
      )
        named.push(client);
      else {
        const customers = await this.customers(client.id, places);
        if (customers.length > 0) parents.push({ id: client.id, name: '' });
      }
    }
    return [...byName(named), ...parents.toSorted((a, b) => a.id.localeCompare(b.id))];
  }

  async customers(clientId: string, places?: readonly GrantPlace[]): Promise<OrgCustomer[]> {
    const named: OrgCustomer[] = [];
    const parents: OrgCustomer[] = [];
    for (const customer of this.tree.customers) {
      if (customer.clientId !== clientId) continue;
      if (
        places === undefined ||
        places.some((p) => covers(p, { clientId, customerId: customer.id }))
      )
        named.push(customer);
      else {
        const products = await this.products(customer.id, places);
        if (products.length > 0) parents.push({ id: customer.id, clientId, name: '' });
      }
    }
    return [...byName(named), ...parents.toSorted((a, b) => a.id.localeCompare(b.id))];
  }

  async customer(customerId: string): Promise<OrgCustomer | null> {
    return this.tree.customers.find((c) => c.id === customerId) ?? null;
  }

  async products(customerId: string, places?: readonly GrantPlace[]): Promise<OrgProduct[]> {
    const named: OrgProduct[] = [];
    const parents: OrgProduct[] = [];
    for (const product of active(this.tree.products)) {
      if (product.customerId !== customerId) continue;
      const target = this.productPlace(product);
      const visible = places === undefined || places.some((p) => covers(p, target));
      const projects = byName(
        active(product.projects).filter(
          ({ id }) => visible || places.some((p) => covers(p, { ...target, projectId: id })),
        ),
      ).map(({ id, productId, name, version }) => ({
        id,
        productId,
        name,
        ...(version !== undefined && { version }),
      }));
      if (visible) named.push({ id: product.id, customerId, name: product.name, projects });
      else if (projects.length > 0)
        parents.push({ id: product.id, customerId, name: '', projectOnly: true, projects });
    }
    return [...byName(named), ...parents.toSorted((a, b) => a.id.localeCompare(b.id))];
  }

  async repositories(
    projectIds: readonly string[],
    places?: readonly GrantPlace[],
  ): Promise<OrgRepository[]> {
    const scope = places === undefined ? undefined : await this.visibleIds(places);
    return byName(
      active(this.tree.repositories).filter(
        (r) =>
          projectIds.includes(r.projectId) &&
          (scope === undefined || scope.repositoryIds.includes(r.id)),
      ),
    ).map(({ id, projectId, name, defaultBranch }) => ({ id, projectId, name, defaultBranch }));
  }

  async repositoriesOfCustomer(
    customerId: string,
    places?: readonly GrantPlace[],
  ): Promise<OrgRepository[]> {
    const products = await this.products(customerId, places);
    return this.repositories(products.flatMap((p) => p.projects.map((project) => project.id)));
  }

  async repositoryIdsOf(
    customerId: string | undefined,
    productId?: string,
    places?: readonly GrantPlace[],
  ): Promise<string[]> {
    const scope = places === undefined ? undefined : await this.visibleIds(places, customerId);
    const projectIds = new Set(
      this.tree.products
        .filter(
          (p) =>
            (customerId === undefined || p.customerId === customerId) &&
            (productId === undefined || p.id === productId),
        )
        .flatMap((p) => p.projects.map((project) => project.id)),
    );
    return byName(
      this.tree.repositories.filter(
        (r) =>
          projectIds.has(r.projectId) &&
          (scope === undefined || scope.repositoryIds.includes(r.id)),
      ),
    ).map((r) => r.id);
  }

  // Read live: the tree is the test's, and nothing caches it.
  async customerOfRepository(repositoryId: string): Promise<string | null> {
    const repository = this.tree.repositories.find((r) => r.id === repositoryId);
    const product = this.tree.products.find((p) =>
      p.projects.some((project) => project.id === repository?.projectId),
    );
    return product?.customerId ?? null;
  }
}
