// The IScopeContextResolver contract against the in-memory fake — part of `pnpm check`. Its
// Prisma twin is test/e2e/change-requests/scope-context-resolver.contract.e2e.spec.ts.

import { randomUUID } from 'node:crypto';

import { FakeScopeContextResolver } from '../../src/shared/core/ports/__fakes__/FakeScopeContextResolver.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { describeScopeContextResolverContract } from './ScopeContextResolver.contract.js';

describeScopeContextResolverContract('FakeScopeContextResolver', () => {
  const store = createInMemoryStore();
  const now = new Date();
  const org = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  return Promise.resolve({
    port: new FakeScopeContextResolver(store),
    seedCr: () => {
      const [clientId, customerId, productId, projectId, repositoryId, crId] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      store.clients.set(clientId, { id: clientId, name: 'Shyfox', ...org });
      store.customers.set(customerId, { id: customerId, clientId, name: 'Rogo', ...org });
      store.products.set(productId, { id: productId, customerId, name: 'RogoRails', ...org });
      store.projects.set(projectId, { id: projectId, productId, name: 'rogo-mvp', ...org });
      store.repositories.set(repositoryId, {
        id: repositoryId,
        projectId,
        name: 'rogo-mvp-repo',
        repoUrl: 'https://example.com/rogo-mvp.git',
        defaultBranch: 'develop',
        clonePath: null,
        ...org,
      });
      store.changeRequests.set(crId, {
        id: crId,
        repositoryId,
        crNumber: 1,
        slug: 'cr-contract',
        title: 'CR contract',
        description: null,
        status: 'draft',
        targetBranch: 'develop',
        autoMerge: true,
        featureBranchName: null,
        worktreePath: null,
        kind: null,
        prUrl: null,
        createdBy: null,
        createdAt: now,
        updatedAt: now,
        revision: 0,
      });
      return Promise.resolve({
        crId,
        expected: {
          changeRequestId: crId,
          repositoryId,
          repositoryName: 'rogo-mvp-repo',
          projectId,
          projectName: 'rogo-mvp',
          productId,
          productName: 'RogoRails',
          customerId,
          customerName: 'Rogo',
          clientId,
          clientName: 'Shyfox',
        },
      });
    },
    reset: () => {
      for (const map of [
        store.changeRequests,
        store.repositories,
        store.projects,
        store.products,
        store.customers,
        store.clients,
      ]) {
        map.clear();
      }
      return Promise.resolve();
    },
  });
});
