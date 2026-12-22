import { randomUUID } from 'node:crypto';
import { workItemInputSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { askableCustomers } from '../../src/agent-execution/core/assist/plain.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { getInFlightService } from '../../src/dispatch/core/in-flight/InFlightService.js';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import { getOrgDirectory } from '../../src/organization/core/ports/OrgDirectory.port.js';
import { getProductReadService } from '../../src/product/core/subjects/ProductReadService.js';
import { getWorkItemReader } from '../../src/work-tracking/core/ports/WorkItemReader.port.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const { clientId, customerId, projectId } = TEST_IDS;
const other = {
  customerId: randomUUID(),
  productId: randomUUID(),
  projectId: randomUUID(),
  repositoryId: randomUUID(),
};
let h: TestHarness;

beforeEach(async () => {
  const people = new FakePeopleStore();
  await people.bootstrap(['operator']);
  const reader = await people.create({
    name: 'Reader',
    identities: [{ provider: 'auth0', subject: 'reader' }],
  });
  await people.give(reader.id, 'viewer', { kind: 'project', id: projectId });
  h = buildTestApp(people);
  const now = new Date();
  const base = { description: null, settings: {}, isActive: true, createdAt: now, updatedAt: now };
  h.store.customers.set(other.customerId, {
    ...base,
    id: other.customerId,
    clientId,
    name: 'Another customer',
  });
  h.store.products.set(other.productId, {
    ...base,
    id: other.productId,
    customerId: other.customerId,
    name: 'Another product',
  });
  h.store.projects.set(other.projectId, {
    ...base,
    id: other.projectId,
    productId: other.productId,
    name: 'Another project',
  });
  h.store.repositories.set(other.repositoryId, {
    ...base,
    id: other.repositoryId,
    projectId: other.projectId,
    name: 'Another repository',
    repoUrl: 'https://example.com/another.git',
    defaultBranch: 'main',
    clonePath: null,
  });
});

afterEach(resetAllPorts);

const workItem = (customer: string, project: string, title: string) =>
  h.workItems.create(
    workItemInputSchema.parse({
      clientId,
      customerId: customer,
      kind: 'bug',
      title,
      description: 'What is broken',
      expected: 'It works',
      projectIds: [project],
    }),
    null,
  );

describe('a reader called outside a request sees every customer', () => {
  it('change requests: summaries and search', async () => {
    const own = await seedChangeRequest(h, { title: 'Own change' });
    const theirs = await seedChangeRequest(h, {
      repositoryId: other.repositoryId,
      title: 'Their change',
    });
    const summaries = await h.changeRequestGateway.summaries([own.id, theirs.id], EVERYONE);
    expect(new Set(summaries.map((row) => row.id))).toEqual(new Set([own.id, theirs.id]));
    const found = await h.changeRequestGateway.search(
      {
        repositoryIds: [TEST_IDS.repositoryId, other.repositoryId],
        q: 'change',
        limit: 10,
      },
      EVERYONE,
    );
    expect(new Set(found.map((row) => row.id))).toEqual(new Set([own.id, theirs.id]));
  });

  it('work tracking: the work item reader', async () => {
    const own = await workItem(customerId, projectId, 'Own bug');
    const theirs = await workItem(other.customerId, other.projectId, 'Their bug');
    const reader = getWorkItemReader();
    expect(await reader.list(customerId, { limit: 10 }, EVERYONE)).toMatchObject([{ id: own.id }]);
    expect(await reader.list(other.customerId, { limit: 10 }, EVERYONE)).toMatchObject([
      { id: theirs.id },
    ]);
    expect(await reader.get(other.customerId, theirs.id, EVERYONE)).toMatchObject({
      id: theirs.id,
    });
  });

  it('product: the read service', async () => {
    const service = getProductReadService();
    for (const customer of [customerId, other.customerId]) {
      const destinations = await service.destinations(customer, EVERYONE);
      expect(destinations.length, customer).toBeGreaterThan(0);
    }
    expect(JSON.stringify(await service.destinations(other.customerId, EVERYONE))).toContain(
      'Another product',
    );
  });

  it('dispatch: the in-flight view', async () => {
    const own = await seedChangeRequest(h, { title: 'Own change', status: 'design' });
    const theirs = await seedChangeRequest(h, {
      repositoryId: other.repositoryId,
      title: 'Their change',
      status: 'design',
    });
    const service = getInFlightService();
    expect((await service.snapshot(customerId, EVERYONE)).items.map((item) => item.id)).toContain(
      own.id,
    );
    expect(
      (await service.snapshot(other.customerId, EVERYONE)).items.map((item) => item.id),
    ).toContain(theirs.id);
  });

  it('agent execution: the customers plain Ask lists', async () => {
    const customers = await askableCustomers(
      'operator',
      getOrgDirectory(),
      getConversationAccess(),
      EVERYONE,
    );
    expect(new Set(customers.map((customer) => customer.id))).toEqual(
      new Set([customerId, other.customerId]),
    );
  });
});
