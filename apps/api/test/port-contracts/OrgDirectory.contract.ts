// The OrgDirectory port CONTRACT for what stage 3 adds to it
// (_plans/initiatives-and-epics/detailed-design-stage3.md, 6b): a customer's
// repositories in one call, and the customer of a repository. Run against the
// fake in `pnpm check` (OrgDirectory.fake.spec.ts) and against Prisma on the
// e2e database (test/e2e/organization/org-directory.contract.e2e.spec.ts).

import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { IOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';

// One client's customer: two products, three projects, a repository each,
// named so that they sort `alpha`, `beta`, `gamma`. Product `Rogo` holds
// `beta` and `gamma`, product `Landing` holds `alpha`.
export interface ContractCustomer {
  clientId: string;
  customerId: string;
  // By name.
  repositoryIds: [string, string, string];
  // Each repository's project, in the same order.
  projectIds: [string, string, string];
  products: { rogo: string; landing: string };
}

// A row to mark inactive: what a person does in Org instead of deleting it.
export type ContractRow =
  | { kind: 'product'; id: string }
  | { kind: 'project'; id: string }
  | { kind: 'repository'; id: string };

export interface OrgDirectoryContractHarness {
  directory: IOrgDirectory;
  addCustomer(): Promise<ContractCustomer>;
  deactivate(row: ContractRow): Promise<void>;
  // Removes these clients and everything under them.
  reset(clientIds: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

export function describeOrgDirectoryContract(
  name: string,
  factory: () => Promise<OrgDirectoryContractHarness>,
): void {
  describe(`OrgDirectory contract — ${name}`, () => {
    let h: OrgDirectoryContractHarness;
    let used: string[] = [];

    async function customer(): Promise<ContractCustomer> {
      const c = await h.addCustomer();
      used.push(c.clientId);
      return c;
    }

    beforeAll(async () => {
      h = await factory();
    });

    afterEach(async () => {
      await h.reset(used);
      used = [];
    });

    afterAll(async () => {
      await h.teardown?.();
    });

    it("answers a customer's repositories across its products, by name, in one call", async () => {
      const c = await customer();
      await customer();
      const repositories = await h.directory.repositoriesOfCustomer(c.customerId);
      expect(repositories.map((r) => r.id)).toEqual(c.repositoryIds);
      // What products then repositories give.
      const products = await h.directory.products(c.customerId);
      const projectIds = products.flatMap((p) => p.projects.map((project) => project.id));
      expect(repositories).toEqual(await h.directory.repositories(projectIds));
    });

    it('resolves lineage from ids and scopes repositories before reading names', async () => {
      const c = await customer();
      const other = await customer();
      const { clientId, customerId } = c;
      const productId = c.products.rogo;
      const projectId = c.projectIds[1];
      const directory = h.directory;
      expect(await directory.placeOf('customer', customerId)).toEqual({ customerId, clientId });
      expect(await directory.placeOf('product', productId)).toEqual({
        clientId,
        customerId,
        productId,
      });
      expect(await directory.placeOf('project', projectId)).toEqual({
        clientId,
        customerId,
        productId,
        projectId,
      });
      expect(await directory.placeOf('repository', c.repositoryIds[1])).toEqual({
        clientId,
        customerId,
        productId,
        projectId,
      });
      expect(await directory.placeOf('project', randomUUID())).toBeNull();
      expect(await directory.repositoriesIn([])).toEqual([]);
      const rows = await directory.repositoriesIn([{ kind: 'project', id: projectId }]);
      expect(rows).toMatchObject([{ name: 'beta', projectId, customerId }]);
      expect(
        await directory.repositoriesIn([{ kind: 'product', id: productId }], other.customerId),
      ).toEqual([]);
      expect(
        (await directory.repositoriesIn([{ kind: 'product', id: productId }])).map((r) => r.name),
      ).toEqual(['beta', 'gamma']);
      expect(
        (await directory.repositoriesIn([{ kind: 'client', id: clientId }])).map((r) => r.id),
      ).toEqual(c.repositoryIds);
      expect(
        (await directory.repositoriesIn([{ kind: 'customer', id: customerId }])).map((r) => r.id),
      ).toEqual(c.repositoryIds);
    });

    it('projects grants down the active tree and returns only opaque ids for ancestors', async () => {
      const c = await customer();
      const other = await customer();
      const { clientId, customerId, projectIds, repositoryIds, products } = c;
      const directory = h.directory;
      const projectOnly = [{ kind: 'project', id: projectIds[1] }] as const;
      expect(await directory.clients([])).toEqual([]);
      expect(await directory.clients(projectOnly)).toEqual([{ id: clientId, name: '' }]);
      expect(await directory.customers(clientId, projectOnly)).toEqual([
        { id: customerId, clientId, name: '' },
      ]);
      expect(await directory.products(customerId, projectOnly)).toMatchObject([
        { id: products.rogo, name: '', projects: [{ id: projectIds[1] }] },
      ]);
      expect(await directory.products(other.customerId, projectOnly)).toEqual([]);
      expect(await directory.repositoryIdsOf(undefined, undefined, projectOnly)).toEqual([
        repositoryIds[1],
      ]);
      expect(await directory.repositoryIdsOf(customerId, products.landing, projectOnly)).toEqual(
        [],
      );
      expect(await directory.repositoriesOfCustomer(customerId, projectOnly)).toMatchObject([
        { id: repositoryIds[1] },
      ]);
      expect(await directory.repositories(projectIds, projectOnly)).toMatchObject([
        { id: repositoryIds[1] },
      ]);
      expect(await directory.visibleIds(projectOnly)).toEqual({
        customerIds: [],
        projects: [{ id: projectIds[1], customerId }],
        repositoryIds: [repositoryIds[1]],
      });
      const productOnly = [{ kind: 'product', id: products.rogo }] as const;
      expect(await directory.products(customerId, productOnly)).toMatchObject([
        { id: products.rogo, name: 'Rogo' },
      ]);
      const customerOnly = [{ kind: 'customer', id: customerId }] as const;
      expect(await directory.products(customerId, customerOnly)).toEqual(
        await directory.products(customerId),
      );
      expect((await directory.visibleIds([{ kind: 'client', id: clientId }])).customerIds).toEqual([
        customerId,
      ]);
      await h.deactivate({ kind: 'project', id: projectIds[1] });
      expect(await directory.clients(projectOnly)).toEqual([]);
      expect(await directory.repositoryIdsOf(customerId, undefined, projectOnly)).toEqual([
        repositoryIds[1],
      ]);
    });

    it('answers none for a customer with no repositories', async () => {
      expect(await h.directory.repositoriesOfCustomer(randomUUID())).toEqual([]);
    });

    it('names the customer of each repository, and none for one it does not know', async () => {
      const c = await customer();
      const other = await customer();
      for (const repositoryId of c.repositoryIds) {
        expect(await h.directory.customerOfRepository(repositoryId)).toBe(c.customerId);
      }
      expect(await h.directory.customerOfRepository(other.repositoryIds[0])).toBe(other.customerId);
      expect(await h.directory.customerOfRepository(randomUUID())).toBeNull();
    });

    // _plans/customer-product-picker.md, 1.5: what a customer owns, for its
    // change requests — every repository, active or not; one product's alone.
    it("answers the ids of a customer's repositories, and of one product of it, by name", async () => {
      const c = await customer();
      await customer();
      const [alpha, beta, gamma] = c.repositoryIds;
      expect(await h.directory.repositoryIdsOf(c.customerId)).toEqual([alpha, beta, gamma]);
      expect(await h.directory.repositoryIdsOf(c.customerId, c.products.rogo)).toEqual([
        beta,
        gamma,
      ]);
      expect(await h.directory.repositoryIdsOf(c.customerId, c.products.landing)).toEqual([alpha]);
    });

    it('counts a deactivated repository, project and product as still the customer’s', async () => {
      const c = await customer();
      const [alpha, beta, gamma] = c.repositoryIds;
      await h.deactivate({ kind: 'repository', id: gamma });
      await h.deactivate({ kind: 'project', id: c.projectIds[1] });
      await h.deactivate({ kind: 'product', id: c.products.landing });
      // What can still be chosen: nothing.
      expect(await h.directory.repositoriesOfCustomer(c.customerId)).toEqual([]);
      expect(await h.directory.repositoryIdsOf(c.customerId)).toEqual([alpha, beta, gamma]);
      expect(await h.directory.repositoryIdsOf(c.customerId, c.products.landing)).toEqual([alpha]);
    });

    it('answers none for another customer’s product and for a customer it does not know', async () => {
      const c = await customer();
      const other = await customer();
      expect(await h.directory.repositoryIdsOf(c.customerId, other.products.rogo)).toEqual([]);
      expect(await h.directory.repositoryIdsOf(c.customerId, randomUUID())).toEqual([]);
      expect(await h.directory.repositoryIdsOf(randomUUID())).toEqual([]);
    });

    // Stage 4, 11: a system names only its customer, and its client is derived from it.
    it('answers one customer with its client, and none for one it does not know', async () => {
      const c = await customer();
      expect(await h.directory.customer(c.customerId)).toMatchObject({
        id: c.customerId,
        clientId: c.clientId,
      });
      expect(await h.directory.customer(randomUUID())).toBeNull();
    });
  });
}
