// What the two published work item ports' contracts share
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4d):
// `WorkItemReader` and `WorkItemChangeRequests` are implemented over the work
// item store, so a contract runs the ports' implementations over the store
// under test — the fake in `pnpm check`, Prisma on the e2e database — with an
// org tree in memory beside it (org data is not what is proved here).

import { randomUUID } from 'node:crypto';

import { type WorkItemInput, type WorkItemKind, workItemInputSchema } from '@rogo/api-schemas';

import {
  FakeOrgDirectory,
  type FakeOrgTree,
} from '../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';
import type { IWorkItemStore } from '../../src/work-tracking/core/work-items/ports/WorkItemStore.port.js';

export interface WorkItemPortsHarness {
  // The store the ports' implementations run over.
  store: IWorkItemStore;
  // Removes every work item, link and plan of these customers.
  reset(customerIds: string[]): Promise<void>;
  teardown?(): Promise<void>;
}

// One customer's org: two projects of one product, a repository each, and a
// third project another product holds.
export interface ContractOrg {
  clientId: string;
  customerId: string;
  projectA: string;
  projectB: string;
  projectC: string;
  repoA: string;
  repoB: string;
  repoC: string;
}

// A tree the contract fills per case; the directory reads it live.
export function contractOrgDirectory(): { directory: FakeOrgDirectory; add: () => ContractOrg } {
  const tree: FakeOrgTree = { clients: [], customers: [], products: [], repositories: [] };
  const directory = new FakeOrgDirectory(tree);
  const add = (): ContractOrg => {
    const org: ContractOrg = {
      clientId: randomUUID(),
      customerId: randomUUID(),
      projectA: randomUUID(),
      projectB: randomUUID(),
      projectC: randomUUID(),
      repoA: randomUUID(),
      repoB: randomUUID(),
      repoC: randomUUID(),
    };
    const productId = randomUUID();
    const otherProductId = randomUUID();
    tree.clients.push({ id: org.clientId, name: 'Shyfox' });
    tree.customers.push({ id: org.customerId, clientId: org.clientId, name: 'Rogo' });
    tree.products.push(
      {
        id: productId,
        customerId: org.customerId,
        name: 'Rogo',
        projects: [
          { id: org.projectA, productId, name: 'rogo-mvp' },
          { id: org.projectB, productId, name: 'rogo-admin' },
        ],
      },
      {
        id: otherProductId,
        customerId: org.customerId,
        name: 'Landing',
        projects: [{ id: org.projectC, productId: otherProductId, name: 'rogo-landing' }],
      },
    );
    tree.repositories.push(
      { id: org.repoA, projectId: org.projectA, name: 'rogo-mvp', defaultBranch: 'develop' },
      { id: org.repoB, projectId: org.projectB, name: 'rogo-admin', defaultBranch: 'main' },
      { id: org.repoC, projectId: org.projectC, name: 'rogo-landing', defaultBranch: 'main' },
    );
    return org;
  };
  return { directory, add };
}

// A work item of the org's customer on project A, with its kind's fields.
export function workItemInput(
  org: ContractOrg,
  kind: WorkItemKind,
  overrides: Record<string, unknown> = {},
): WorkItemInput {
  const own = new Map<WorkItemKind, Record<string, unknown>>(
    Object.entries({
      initiative: { successMeasure: 'Churn under 2%' },
      epic: { outOfScope: 'Mobile' },
      request: { requestType: 'feature', why: 'Operators ask for it' },
      bug: {
        severity: 'high',
        expected: 'It logs in',
        steps: '1. Open\n2. Click',
        environment: 'production, v1.4.2',
        evidence: 'corr_abc',
      },
      tech_debt: {
        cost: 'Every deploy takes an hour',
        proposedFix: 'Cache the build',
        foundIn: 'CR-12',
        category: 'operations',
      },
    }) as [WorkItemKind, Record<string, unknown>][],
  );
  return workItemInputSchema.parse({
    clientId: org.clientId,
    customerId: org.customerId,
    kind,
    title: `A ${kind}`,
    description: `What the ${kind} is`,
    ...(kind !== 'initiative' && {
      acceptanceCriteria: 'It works\n\n  It is fast  ',
      projectIds: [org.projectA],
    }),
    reporter: 'ops@example.com',
    ...own.get(kind),
    ...overrides,
  });
}
