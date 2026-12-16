// `GET /api/tenants` and `GET /api/work-items/choices`
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 2), against
// the fakes: the org directory is a live view of the harness's seeded tree.

import { randomUUID } from 'node:crypto';
import {
  choicesResponseSchema,
  tenantsResponseSchema,
  workItemListResponseSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGrants } from '../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../src/organization/core/ports/Grants.port.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('/api/tenants and /api/work-items/choices', () => {
  let h: TestHarness;

  beforeEach(() => {
    h = buildTestApp();
  });

  afterEach(() => {
    resetAllPorts();
  });

  it('lists every client with its customers and their products, for the switcher', async () => {
    const client = first(h.store.clients.values());
    const customer = first(h.store.customers.values());
    const product = first(h.store.products.values());
    const project = first(h.store.projects.values());
    const res = await request(h.app).get('/api/tenants');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      access: 'all',
      clients: [
        {
          id: client.id,
          name: client.name,
          customers: [
            {
              id: customer.id,
              name: customer.name,
              products: [{ id: product.id, name: product.name, projectIds: [project.id] }],
            },
          ],
        },
      ],
    });
  });

  it("names a customer's products, projects, repositories and Initiatives", async () => {
    const customer = first(h.store.customers.values());
    const product = first(h.store.products.values());
    const project = first(h.store.projects.values());
    const repository = first(h.store.repositories.values());
    const initiative = await request(h.app).post('/api/work-items').send({
      kind: 'initiative',
      clientId: customer.clientId,
      customerId: customer.id,
      title: 'Fewer failed logins',
      description: 'Nobody is locked out',
    });
    await request(h.app)
      .post('/api/work-items')
      .send({
        kind: 'request',
        clientId: customer.clientId,
        customerId: customer.id,
        title: 'Magic links',
        description: 'Log in without a password',
        projectIds: [project.id],
      });

    const res = await request(h.app)
      .get('/api/work-items/choices')
      .query({ customerId: customer.id });
    expect(res.status).toBe(200);
    expect(res.body.data.products).toEqual([
      {
        id: product.id,
        name: product.name,
        projects: [
          {
            id: project.id,
            name: project.name,
            repositories: [{ id: repository.id, name: repository.name }],
          },
        ],
      },
    ]);
    expect(res.body.data.initiatives).toEqual([
      expect.objectContaining({ id: initiative.body.data.id, displayNumber: 'I-1' }),
    ]);
  });

  it('offers only the granted project and keeps sibling work out of related rows and totals', async () => {
    const product = first(h.orgDirectory.tree.products);
    const project = first(product.projects);
    const { customerId } = product;
    const { clientId } = first(h.orgDirectory.tree.customers);
    const sibling = { id: randomUUID(), productId: product.id, name: 'Hidden sibling' };
    h.store.projects.set(sibling.id, { ...first(h.store.projects.values()), ...sibling });
    const create = async (title: string, projectId: string) => {
      const response = await request(h.app)
        .post('/api/work-items')
        .send({
          kind: 'request',
          clientId,
          customerId,
          title,
          description: 'Details',
          projectIds: [projectId],
        })
        .expect(201);
      return String(response.body.data.id);
    };
    const own = await create('Visible', project.id);
    const other = await create('Hidden work', sibling.id);
    await h.workItems.putWorkItemOrder(customerId, {
      workItemId: own,
      afterWorkItemId: other,
      note: 'Hidden dependency',
      by: null,
    });
    const grants = new FakeGrants().grant('reader', 'viewer', { kind: 'project', id: project.id });
    registerGrants(grants);
    const get = (url: string) => request(h.app).get(`/api/${url}`).set('x-test-user', 'reader');
    const tenants = tenantsResponseSchema.parse((await get('tenants').expect(200)).body.data);
    expect(tenants).toEqual({
      access: 'customer',
      scope: 'project',
      clients: [
        {
          id: clientId,
          name: '',
          customers: [
            {
              id: customerId,
              name: '',
              products: [{ id: product.id, name: '', projectIds: [project.id] }],
            },
          ],
        },
      ],
    });
    const choices = choicesResponseSchema.parse(
      (await get('work-items/choices').query({ customerId }).expect(200)).body.data,
    );
    expect(choices).toMatchObject({
      products: [{ name: '', projects: [{ id: project.id, name: project.name }] }],
      initiatives: [],
    });
    const list = workItemListResponseSchema.parse(
      (await get('work-items').query({ customerId }).expect(200)).body,
    );
    expect(list).toMatchObject({ data: [{ id: own, comesAfter: [] }], customerTotal: 1, total: 1 });
    expect(list.names.projects).toEqual({
      [project.id]: { name: project.name, productId: product.id, productName: '' },
    });
    expect(list.counts.project).toEqual({ [project.id]: 1 });
    expect(
      (await get('work-items').query({ customerId, q: 'Hidden' }).expect(200)).body,
    ).toMatchObject({ data: [], total: 0, customerTotal: 1 });
    await get('work-items/by-number/2').query({ customerId }).expect(404);
  });

  it('refuses a request with no customer', async () => {
    expect((await request(h.app).get('/api/work-items/choices')).status).toBe(400);
  });
});
