import { productSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('/api/products', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists products', async () => {
    const res = await request(harness.app).get('/api/products').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    for (const p of res.body.data as unknown[]) productSchema.parse(p);
  });

  it('round-trips create → get → update → delete, and 404s after', async () => {
    const created = await request(harness.app)
      .post('/api/products')
      .set(auth)
      .send({ customerId: TEST_IDS.customerId, name: 'Round Trip' });
    expect(created.status).toBe(201);
    expect(created.body.data.customerId).toBe(TEST_IDS.customerId);
    const id = created.body.data.id as string;

    const got = await request(harness.app).get(`/api/products/${id}`).set(auth);
    expect(got.status).toBe(200);
    expect(got.body.data.id).toBe(id);
    productSchema.parse(got.body.data);

    const updated = await request(harness.app)
      .put(`/api/products/${id}`)
      .set(auth)
      .send({ description: 'updated by int' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.description).toBe('updated by int');

    expect((await request(harness.app).delete(`/api/products/${id}`).set(auth)).status).toBe(204);
    expect((await request(harness.app).get(`/api/products/${id}`).set(auth)).status).toBe(404);
  });

  it('400s on a malformed body (missing customerId)', async () => {
    const res = await request(harness.app)
      .post('/api/products')
      .set(auth)
      .send({ name: 'no parent' });
    expect(res.status).toBe(400);
    expect(harness.store.products.size).toBe(1);
  });

  // The cascade is the fake product service's own (FakeProductService.delete): Postgres's FK
  // cascade is adapter behaviour no fake-backed test reaches.
  it('lists a new child project and cascade-deletes it with the product', async () => {
    const prod = await request(harness.app)
      .post('/api/products')
      .set(auth)
      .send({ customerId: TEST_IDS.customerId, name: 'Parent' });
    const prodId = prod.body.data.id as string;
    const proj = await request(harness.app)
      .post('/api/projects')
      .set(auth)
      .send({ productId: prodId, name: 'Child' });
    expect(proj.status).toBe(201);
    const projId = proj.body.data.id as string;

    const children = await request(harness.app).get(`/api/products/${prodId}/projects`).set(auth);
    expect(children.status).toBe(200);
    expect((children.body.data as { id: string }[]).map((p) => p.id)).toEqual([projId]);

    const preview = await request(harness.app)
      .get(`/api/products/${prodId}/delete-preview`)
      .set(auth);
    expect(preview.body.data).toMatchObject({ projects: 1, repositories: 0 });

    expect((await request(harness.app).delete(`/api/products/${prodId}`).set(auth)).status).toBe(
      204,
    );
    expect((await request(harness.app).get(`/api/projects/${projId}`).set(auth)).status).toBe(404);
    // The seeded product's own project is untouched.
    expect(
      (await request(harness.app).get(`/api/projects/${TEST_IDS.projectId}`).set(auth)).status,
    ).toBe(200);
  });

  it('creates a product scoped to a customer', async () => {
    const res = await request(harness.app)
      .post('/api/products')
      .set(auth)
      .send({ customerId: TEST_IDS.customerId, name: 'Another Product' });
    expect(res.status).toBe(201);
    expect(res.body.data.customerId).toBe(TEST_IDS.customerId);
  });

  it('updates a product', async () => {
    const res = await request(harness.app)
      .put(`/api/products/${TEST_IDS.productId}`)
      .set(auth)
      .send({ description: 'Updated' });
    expect(res.status).toBe(200);
    expect(res.body.data.description).toBe('Updated');
  });

  it('previewDelete reports project/repository counts only', async () => {
    const res = await request(harness.app)
      .get(`/api/products/${TEST_IDS.productId}/delete-preview`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ projects: 1, repositories: 1 });
    expect(res.body.data.customers).toBeUndefined();
    expect(res.body.data.products).toBeUndefined();
  });

  it('lists projects via the child endpoint', async () => {
    const res = await request(harness.app)
      .get(`/api/products/${TEST_IDS.productId}/projects`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});
