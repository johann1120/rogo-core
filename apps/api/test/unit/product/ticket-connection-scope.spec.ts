import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { FakeTicketWork } from '../../../src/product/core/ports/__fakes__/FakeTicketWork.js';
import {
  type ConnectionScope,
  connectionScopeProblems,
  scopeProblems,
  scopeProblemText,
} from '../../../src/product/core/tickets/connection-scope.js';
import { FakeOrgDirectory } from '../../../src/shared/core/ports/__fakes__/FakeOrgDirectory.js';

const ids = {
  client: randomUUID(),
  customer: randomUUID(),
  product: randomUUID(),
  project: randomUUID(),
  repository: randomUUID(),
  otherCustomer: randomUUID(),
  otherProduct: randomUUID(),
  otherProject: randomUUID(),
  otherRepository: randomUUID(),
  system: randomUUID(),
};

function sources() {
  const directory = new FakeOrgDirectory({
    clients: [{ id: ids.client, name: 'Client' }],
    customers: [
      { id: ids.customer, clientId: ids.client, name: 'Nexus' },
      { id: ids.otherCustomer, clientId: ids.client, name: 'Other' },
    ],
    products: [
      {
        id: ids.product,
        customerId: ids.customer,
        name: 'Portal',
        projects: [{ id: ids.project, productId: ids.product, name: 'Portal' }],
      },
      {
        id: ids.otherProduct,
        customerId: ids.otherCustomer,
        name: 'Theirs',
        projects: [{ id: ids.otherProject, productId: ids.otherProduct, name: 'Theirs' }],
      },
    ],
    repositories: [
      { id: ids.repository, projectId: ids.project, name: 'portal', defaultBranch: 'main' },
      {
        id: ids.otherRepository,
        projectId: ids.otherProject,
        name: 'theirs',
        defaultBranch: 'main',
      },
    ],
  });
  const work = new FakeTicketWork();
  work.proposers.set(ids.system, {
    id: ids.system,
    active: true,
    proposalsCustomerId: ids.customer,
  });
  return { directory, work };
}

function connection(over: Partial<ConnectionScope> = {}): ConnectionScope {
  return {
    reconnectNeeded: false,
    customerId: ids.customer,
    systemId: ids.system,
    modules: [mapped(ids.project, ids.repository)],
    ...over,
  };
}

const mapped = (projectId: string, repositoryId: string | null) => ({
  name: 'Portal',
  itemId: '1',
  description: '',
  used: true,
  ownerId: '2',
  productItemId: '31',
  parentItemId: '3',
  projectId,
  repositoryId,
  builtByRogo: true,
});

describe('the ticket board connection’s customer scope', () => {
  it('passes a connection whose projects, repositories and System are the customer’s', async () => {
    expect(await connectionScopeProblems(connection(), sources())).toEqual([]);
  });

  it('checks module repositories even when there is no project', async () => {
    const modules = [
      {
        name: 'Portal',
        description: '',
        itemId: '1',
        productItemId: '31',
        parentItemId: '2',
        ownerId: '3',
        used: true,
        builtByRogo: false,
        projectId: null,
        repositoryId: ids.otherRepository,
      },
    ];
    expect(await connectionScopeProblems(connection({ modules }), sources())).toEqual([
      { code: 'repository_outside_customer', id: ids.otherRepository },
    ]);
  });

  it('refuses another customer’s project and repository', async () => {
    expect(
      await connectionScopeProblems(
        connection({
          modules: [
            mapped(ids.otherProject, ids.repository),
            mapped(ids.project, ids.otherRepository),
          ],
        }),
        sources(),
      ),
    ).toEqual([
      { code: 'project_outside_customer', id: ids.otherProject },
      { code: 'repository_outside_customer', id: ids.otherRepository },
    ]);
  });

  it('refuses a customer Rogo does not know before reading anything else', async () => {
    const unknown = randomUUID();
    expect(await connectionScopeProblems(connection({ customerId: unknown }), sources())).toEqual([
      { code: 'unknown_customer', id: unknown },
    ]);
  });

  it('refuses an unknown System, a deactivated one, and one whose proposals go elsewhere', async () => {
    const s = sources();
    const unknown = randomUUID();
    expect(await connectionScopeProblems(connection({ systemId: unknown }), s)).toEqual([
      { code: 'system_unknown', id: unknown },
    ]);
    s.work.proposers.set(ids.system, {
      id: ids.system,
      active: false,
      proposalsCustomerId: ids.customer,
    });
    expect(await connectionScopeProblems(connection(), s)).toEqual([
      { code: 'system_inactive', id: ids.system },
    ]);
    s.work.proposers.set(ids.system, { id: ids.system, active: true, proposalsCustomerId: null });
    expect(await connectionScopeProblems(connection(), s)).toEqual([
      { code: 'system_other_customer', id: ids.system },
    ]);
  });

  it('fails closed when the System is reassigned after the connection was made', async () => {
    const s = sources();
    expect(await connectionScopeProblems(connection(), s)).toEqual([]);
    s.work.proposers.set(ids.system, {
      id: ids.system,
      active: true,
      proposalsCustomerId: ids.otherCustomer,
    });
    expect(await connectionScopeProblems(connection(), s)).toEqual([
      { code: 'system_other_customer', id: ids.system },
    ]);
  });

  it('fails closed when a mapped project moves to another customer', async () => {
    const s = sources();
    const [mine] = s.directory.tree.products;
    if (mine === undefined) throw new Error('fixture');
    mine.customerId = ids.otherCustomer;
    expect(await connectionScopeProblems(connection(), s)).toEqual([
      { code: 'project_outside_customer', id: ids.project },
      { code: 'repository_outside_customer', id: ids.repository },
    ]);
  });

  it('is decided by the facts alone, and says each problem in words', () => {
    const problems = scopeProblems(connection(), {
      customerKnown: true,
      projectIds: new Set(),
      repositoryIds: new Set([ids.repository]),
      proposer: null,
    });
    expect(problems).toEqual([
      { code: 'project_outside_customer', id: ids.project },
      { code: 'system_unknown', id: ids.system },
    ]);
    expect(scopeProblemText(problems)).toBe(
      `${ids.project} is not a project of this customer; ${ids.system} is not a System Rogo knows`,
    );
  });
});

it('refuses an outdated connection even within the correct customer', async () => {
  expect(await connectionScopeProblems(connection({ reconnectNeeded: true }), sources())).toEqual([
    { code: 'reconnect_needed', id: ids.customer },
  ]);
});
