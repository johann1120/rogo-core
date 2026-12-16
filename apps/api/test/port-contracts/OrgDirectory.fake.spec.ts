// The OrgDirectory contract over the in-memory directory — part of
// `pnpm check`. Its Prisma twin is test/e2e/organization/org-directory.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import {
  FakeOrgDirectory,
  type FakeOrgTree,
} from '../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';

import { describeOrgDirectoryContract } from './OrgDirectory.contract.js';

describeOrgDirectoryContract('FakeOrgDirectory', () => {
  const tree: FakeOrgTree = { clients: [], customers: [], products: [], repositories: [] };
  return Promise.resolve({
    directory: new FakeOrgDirectory(tree),
    addCustomer: () => {
      const clientId = randomUUID();
      const customerId = randomUUID();
      const [productA, productB] = [randomUUID(), randomUUID()];
      const [p1, p2, p3] = [randomUUID(), randomUUID(), randomUUID()];
      const repositoryIds: [string, string, string] = [randomUUID(), randomUUID(), randomUUID()];
      tree.clients.push({ id: clientId, name: 'Shyfox' });
      tree.customers.push({ id: customerId, clientId, name: 'Rogo' });
      tree.products.push(
        {
          id: productA,
          customerId,
          name: 'Rogo',
          projects: [
            { id: p1, productId: productA, name: 'rogo-mvp' },
            { id: p2, productId: productA, name: 'rogo-admin' },
          ],
        },
        {
          id: productB,
          customerId,
          name: 'Landing',
          projects: [{ id: p3, productId: productB, name: 'rogo-landing' }],
        },
      );
      tree.repositories.push(
        { id: repositoryIds[1], projectId: p1, name: 'beta', defaultBranch: 'develop' },
        { id: repositoryIds[0], projectId: p3, name: 'alpha', defaultBranch: 'main' },
        { id: repositoryIds[2], projectId: p2, name: 'gamma', defaultBranch: 'main' },
      );
      return Promise.resolve({
        clientId,
        customerId,
        repositoryIds,
        projectIds: [p3, p1, p2],
        products: { rogo: productA, landing: productB },
      });
    },
    deactivate: (row) => {
      const rows: { id: string; isActive?: boolean }[] = {
        product: tree.products,
        project: tree.products.flatMap((p) => p.projects),
        repository: tree.repositories,
      }[row.kind];
      const found = rows.find((r) => r.id === row.id);
      if (found === undefined) throw new Error(`no ${row.kind} ${row.id}`);
      found.isActive = false;
      return Promise.resolve();
    },
    reset: (clientIds) => {
      const customers = new Set(
        tree.customers.filter((c) => clientIds.includes(c.clientId)).map((c) => c.id),
      );
      const projects = new Set(
        tree.products
          .filter((p) => customers.has(p.customerId))
          .flatMap((p) => p.projects.map((project) => project.id)),
      );
      tree.clients = tree.clients.filter((c) => !clientIds.includes(c.id));
      tree.customers = tree.customers.filter((c) => !customers.has(c.id));
      tree.products = tree.products.filter((p) => !customers.has(p.customerId));
      tree.repositories = tree.repositories.filter((r) => !projects.has(r.projectId));
      return Promise.resolve();
    },
  });
});
