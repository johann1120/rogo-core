// `GET /api/work-items/:id/customer` (_plans/work-tracking-agent-interface.md, 1.5), against the
// fakes: whose a work item is and the number a person reads it by, whatever customer the caller
// has picked — what the web's `/work-items/open/<id>` link switches the tenant to. 404 for a work
// item there is none of; refused to a System by the default deny.

import { randomUUID } from 'node:crypto';

import { workItemInputSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ops@example.com' };
const OTHER_CUSTOMER = '00000000-0000-4000-8000-00000000bb01';
const OTHER_CLIENT = '00000000-0000-4000-8000-00000000bb02';

function first<T>(values: Iterable<T>): T {
  const [value] = values;
  if (value === undefined) throw new Error('the harness seeds one of each');
  return value;
}

describe('GET /api/work-items/:id/customer', () => {
  let h: TestHarness;
  let customerId: string;
  let clientId: string;

  beforeEach(() => {
    h = buildTestApp();
    const customer = first(h.store.customers.values());
    customerId = customer.id;
    clientId = customer.clientId;
  });

  afterEach(() => {
    resetAllPorts();
  });

  // Straight into the store: the route reads whose a work item is, not how it was filed, and a
  // work item of a customer the harness has no org rows for is the case that matters.
  const fileIn = (customer: string, client: string, kind: 'bug' | 'request') =>
    h.workItems.create(
      workItemInputSchema.parse({
        kind,
        clientId: client,
        customerId: customer,
        title: kind === 'bug' ? 'Login fails' : 'Export to CSV',
        description: kind === 'bug' ? 'It 500s' : 'Customers ask for it',
        ...(kind === 'bug' && { expected: 'It logs in' }),
        projectIds: [randomUUID()],
      }),
      null,
    );

  it('answers the customer and display number of a work item of any customer', async () => {
    const mine = await fileIn(customerId, clientId, 'request');
    await fileIn(OTHER_CUSTOMER, OTHER_CLIENT, 'request');
    const theirs = await fileIn(OTHER_CUSTOMER, OTHER_CLIENT, 'bug');

    const own = await request(h.app).get(`/api/work-items/${mine.id}/customer`).set(PERSON);
    expect(own.status).toBe(200);
    expect(own.body.data).toEqual({ customerId, displayNumber: 'RQ-1' });

    // Numbers are per customer: the other customer's Bug is its second work item.
    const other = await request(h.app).get(`/api/work-items/${theirs.id}/customer`).set(PERSON);
    expect(other.status).toBe(200);
    expect(other.body.data).toEqual({ customerId: OTHER_CUSTOMER, displayNumber: 'B-2' });
  });

  it('is a 404 for a work item there is none of, and a 400 for an id that is not one', async () => {
    const missing = await request(h.app)
      .get(`/api/work-items/${randomUUID()}/customer`)
      .set(PERSON);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('NOT_FOUND');
    const malformed = await request(h.app).get('/api/work-items/not-an-id/customer').set(PERSON);
    expect(malformed.status).toBe(400);
  });

  it('is refused to a System, even for its own customer’s work item', async () => {
    await h.systems.add({
      name: 'Postmortems',
      auth0ClientId: 'pm-client',
      customerId,
      createdBy: 'ops@example.com',
    });
    const mine = await fileIn(customerId, clientId, 'bug');
    const res = await request(h.app)
      .get(`/api/work-items/${mine.id}/customer`)
      .set({ 'x-test-user': 'pm-client@clients' });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
  });
});
