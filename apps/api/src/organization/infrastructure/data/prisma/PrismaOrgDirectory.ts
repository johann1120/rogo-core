import type { GrantPlace, Place } from '../../../../shared/core/domain/permission.js';
// The org data the features read, straight from the org tables
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1). Nested
// reads down Client → Customer → Product → Project → Repository, as
// `PrismaScopeContextResolver` does; nothing from `data/frozen/`.
//
// Inactive rows are left out: a picker offers only what can still be chosen.
// A work item that names one keeps it, and the form marks it (decision 12).
// `customerOfRepository` and `repositoryIdsOf` are the exceptions: they name
// the owner of any repository, because a change request's events are routed
// by it and a customer's change requests are listed by it.

import type { Prisma, PrismaClient } from '@prisma/client';

import type {
  IOrgDirectory,
  LocatedRepository,
  OrgClient,
  OrgCustomer,
  OrgPlaceKind,
  OrgProduct,
  OrgRepository,
  VisibleOrgIds,
} from '../../../core/ports/OrgDirectory.port.js';

const productOwner = {
  id: true,
  customerId: true,
  customer: { select: { clientId: true } },
} as const;
const projectOwner = { id: true, product: { select: productOwner } } as const;

function productPlace(product: {
  id: string;
  customerId: string;
  customer: { clientId: string };
}): Place {
  return {
    clientId: product.customer.clientId,
    customerId: product.customerId,
    productId: product.id,
  };
}

function idsOf(places: readonly GrantPlace[]) {
  return (kind: GrantPlace['kind']) =>
    places.flatMap((place) =>
      place.kind !== 'everything' && place.kind === kind ? [place.id] : [],
    );
}

function treeScope(places?: readonly GrantPlace[]) {
  if (places === undefined || places.some((place) => place.kind === 'everything')) return;
  const ids = idsOf(places);
  const client = { id: { in: ids('client') } };
  const customer = { OR: [{ id: { in: ids('customer') } }, { client }] };
  const product = { OR: [{ id: { in: ids('product') } }, { customer }] };
  const project = { OR: [{ id: { in: ids('project') } }, { product }] };
  const grantedProject = { isActive: true, id: { in: ids('project') } };
  const belowProduct = { projects: { some: grantedProject } };
  const belowCustomer = {
    products: { some: { isActive: true, OR: [{ id: { in: ids('product') } }, belowProduct] } },
  };
  const belowClient = {
    customers: { some: { isActive: true, OR: [{ id: { in: ids('customer') } }, belowCustomer] } },
  };
  return {
    client,
    customer,
    product,
    project,
    grantedProject,
    belowProduct,
    belowCustomer,
    belowClient,
  };
}

function repositoryScope(places?: readonly GrantPlace[]): Prisma.RepositoryWhereInput {
  if (places === undefined || places.some((place) => place.kind === 'everything')) return {};
  const ids = idsOf(places);
  return {
    OR: [
      { projectId: { in: ids('project') } },
      { project: { productId: { in: ids('product') } } },
      { project: { product: { customerId: { in: ids('customer') } } } },
      { project: { product: { customer: { clientId: { in: ids('client') } } } } },
    ],
  };
}

const BY_NAME = { name: 'asc' } as const;

const REPOSITORY_SELECT = { id: true, projectId: true, name: true, defaultBranch: true } as const;

// How long a repository's customer is kept (stage 3, 6b): org writes are in
// the frozen org feature, which tells nobody, so a TTL bounds how long a
// moved repository's work keeps going to its old customer.
const CUSTOMER_TTL_MS = 60_000;

export class PrismaOrgDirectory implements IOrgDirectory {
  private readonly customerOf = new Map<string, { customerId: string | null; until: number }>();

  constructor(
    private readonly prisma: PrismaClient,
    private readonly now: () => number = Date.now,
  ) {}

  async visibleIds(places: readonly GrantPlace[], customerId?: string): Promise<VisibleOrgIds> {
    const scope = treeScope(places);
    const [customers, projects] = await Promise.all([
      this.prisma.customer.findMany({
        where: { ...scope?.customer, ...(customerId !== undefined && { id: customerId }) },
        select: { id: true },
      }),
      this.prisma.project.findMany({
        where: { ...scope?.project, ...(customerId !== undefined && { product: { customerId } }) },
        select: {
          id: true,
          product: { select: { customerId: true } },
          repositories: { select: { id: true } },
        },
      }),
    ]);
    return {
      customerIds: customers.map(({ id }) => id),
      projects: projects.map(({ id, product }) => ({ id, customerId: product.customerId })),
      repositoryIds: projects.flatMap(({ repositories }) => repositories.map(({ id }) => id)),
    };
  }

  async placeOf(kind: OrgPlaceKind, id: string): Promise<Place | null> {
    if (kind === 'customer') {
      const customer = await this.prisma.customer.findUnique({
        where: { id },
        select: { clientId: true },
      });
      return customer && { clientId: customer.clientId, customerId: id };
    }
    if (kind === 'product') {
      const product = await this.prisma.product.findUnique({ where: { id }, select: productOwner });
      return product && productPlace(product);
    }
    const project =
      kind === 'project'
        ? await this.prisma.project.findUnique({ where: { id }, select: projectOwner })
        : await this.projectOfRepository(id);
    return project ? { ...productPlace(project.product), projectId: project.id } : null;
  }

  private async projectOfRepository(id: string) {
    const row = await this.prisma.repository.findUnique({
      where: { id },
      select: { project: { select: projectOwner } },
    });
    return row?.project;
  }

  async repositoriesIn(
    places: readonly GrantPlace[],
    customerId?: string,
  ): Promise<LocatedRepository[]> {
    if (places.length === 0) return [];
    const rows = await this.prisma.repository.findMany({
      where: {
        ...repositoryScope(places),
        isActive: true,
        project: {
          isActive: true,
          product: { isActive: true, ...(customerId !== undefined && { customerId }) },
        },
      },
      select: {
        ...REPOSITORY_SELECT,
        project: { select: { product: { select: { customerId: true } } } },
      },
      orderBy: BY_NAME,
    });
    return rows.map(({ project, ...repo }) => ({
      ...repo,
      customerId: project.product.customerId,
    }));
  }

  async clients(places?: readonly GrantPlace[]): Promise<OrgClient[]> {
    const scope = treeScope(places);
    const named = await this.prisma.client.findMany({
      where: { isActive: true, ...scope?.client },
      select: { id: true, name: true },
      orderBy: BY_NAME,
    });
    if (!scope) return named;
    const parents = await this.prisma.client.findMany({
      where: { isActive: true, NOT: scope.client, ...scope.belowClient },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return [...named, ...parents.map(({ id }) => ({ id, name: '' }))];
  }

  async customers(clientId: string, places?: readonly GrantPlace[]): Promise<OrgCustomer[]> {
    const scope = treeScope(places);
    const named = await this.prisma.customer.findMany({
      where: { clientId, isActive: true, ...scope?.customer },
      select: { id: true, clientId: true, name: true },
      orderBy: BY_NAME,
    });
    if (!scope) return named;
    const parents = await this.prisma.customer.findMany({
      where: { clientId, isActive: true, NOT: scope.customer, ...scope.belowCustomer },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    return [...named, ...parents.map(({ id }) => ({ id, clientId, name: '' }))];
  }

  async customer(customerId: string): Promise<OrgCustomer | null> {
    return this.prisma.customer.findFirst({
      where: { id: customerId, isActive: true },
      select: { id: true, clientId: true, name: true },
    });
  }

  async products(customerId: string, places?: readonly GrantPlace[]): Promise<OrgProduct[]> {
    const scope = treeScope(places);
    const projectSelect = { id: true, productId: true, name: true, version: true } as const;
    const named = await this.prisma.product.findMany({
      where: { customerId, isActive: true, ...scope?.product },
      select: {
        id: true,
        customerId: true,
        name: true,
        projects: {
          where: { isActive: true },
          select: projectSelect,
          orderBy: BY_NAME,
        },
      },
      orderBy: BY_NAME,
    });
    if (!scope) return named;
    const parents = await this.prisma.product.findMany({
      where: { customerId, isActive: true, NOT: scope.product, ...scope.belowProduct },
      select: {
        id: true,
        projects: { where: scope.grantedProject, select: projectSelect, orderBy: BY_NAME },
      },
      orderBy: { id: 'asc' },
    });
    return [
      ...named,
      ...parents.map(({ id, projects }) => ({
        id,
        customerId,
        name: '',
        projectOnly: true as const,
        projects,
      })),
    ];
  }

  async repositories(
    projectIds: readonly string[],
    places?: readonly GrantPlace[],
  ): Promise<OrgRepository[]> {
    if (projectIds.length === 0) return [];
    return this.prisma.repository.findMany({
      where: { projectId: { in: [...projectIds] }, isActive: true, ...repositoryScope(places) },
      select: REPOSITORY_SELECT,
      orderBy: BY_NAME,
    });
  }

  async repositoriesOfCustomer(
    customerId: string,
    places?: readonly GrantPlace[],
  ): Promise<OrgRepository[]> {
    return this.prisma.repository.findMany({
      where: {
        ...repositoryScope(places),
        isActive: true,
        project: { isActive: true, product: { customerId, isActive: true } },
      },
      select: REPOSITORY_SELECT,
      orderBy: BY_NAME,
    });
  }

  async repositoryIdsOf(
    customerId: string | undefined,
    productId?: string,
    places?: readonly GrantPlace[],
  ): Promise<string[]> {
    const rows = await this.prisma.repository.findMany({
      where: {
        ...repositoryScope(places),
        project: {
          product: {
            ...(customerId !== undefined && { customerId }),
            ...(productId !== undefined && { id: productId }),
          },
        },
      },
      select: { id: true },
      orderBy: BY_NAME,
    });
    return rows.map((row) => row.id);
  }

  async customerOfRepository(repositoryId: string): Promise<string | null> {
    const kept = this.customerOf.get(repositoryId);
    if (kept !== undefined && kept.until > this.now()) return kept.customerId;
    const row = await this.prisma.repository.findUnique({
      where: { id: repositoryId },
      select: { project: { select: { product: { select: { customerId: true } } } } },
    });
    const customerId = row?.project.product.customerId ?? null;
    this.customerOf.set(repositoryId, { customerId, until: this.now() + CUSTOMER_TTL_MS });
    return customerId;
  }
}
