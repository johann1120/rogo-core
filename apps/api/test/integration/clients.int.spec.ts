import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  buildTestApp,
  resetAllPorts,
  SEEDED_ACTIVITIES,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('/api/clients', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('GET /', () => {
    it('returns the paginated envelope', async () => {
      const res = await request(harness.app).get('/api/clients').set(auth);
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
      expect(res.body).toHaveProperty('nextCursor');
      expect(res.body.data).toHaveLength(1);
      expect(res.body.nextCursor).toBeNull();
    });

    it('respects the limit query param', async () => {
      // Seed a second client to make pagination observable.
      await request(harness.app).post('/api/clients').set(auth).send({ name: 'B' });
      const res = await request(harness.app).get('/api/clients?limit=1').set(auth);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.nextCursor).not.toBeNull();
    });

    it('caps limit at 100 (validation rejects 101)', async () => {
      const res = await request(harness.app).get('/api/clients?limit=101').set(auth);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('GET /:id', () => {
    it('returns the seeded client', async () => {
      const res = await request(harness.app).get(`/api/clients/${TEST_IDS.clientId}`).set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data.name).toBe('Test Client');
    });

    it('404s on unknown id', async () => {
      const res = await request(harness.app)
        .get('/api/clients/00000000-0000-4000-8000-999999999999')
        .set(auth);
      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('NOT_FOUND');
    });

    it('400s on malformed id', async () => {
      const res = await request(harness.app).get('/api/clients/not-a-uuid').set(auth);
      expect(res.status).toBe(400);
    });
  });

  describe('POST /', () => {
    it('creates a client', async () => {
      const res = await request(harness.app)
        .post('/api/clients')
        .set(auth)
        .send({ name: 'New Client', description: 'hello' });
      expect(res.status).toBe(201);
      expect(res.body.data.name).toBe('New Client');
      expect(res.body.data.description).toBe('hello');
    });

    it('400s on missing name', async () => {
      const res = await request(harness.app).post('/api/clients').set(auth).send({});
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('PUT /:id', () => {
    it('updates a client', async () => {
      const res = await request(harness.app)
        .put(`/api/clients/${TEST_IDS.clientId}`)
        .set(auth)
        .send({ name: 'Renamed' });
      expect(res.status).toBe(200);
      expect(res.body.data.name).toBe('Renamed');
    });

    it('404s on unknown id', async () => {
      const res = await request(harness.app)
        .put('/api/clients/00000000-0000-4000-8000-999999999999')
        .set(auth)
        .send({ name: 'X' });
      expect(res.status).toBe(404);
    });
  });

  describe('DELETE /:id', () => {
    it('cascades through the whole subtree', async () => {
      const res = await request(harness.app).delete(`/api/clients/${TEST_IDS.clientId}`).set(auth);
      expect(res.status).toBe(204);
      // Subtree is gone — customer, product, project, repository.
      expect(harness.store.clients.size).toBe(0);
      expect(harness.store.customers.size).toBe(0);
      expect(harness.store.products.size).toBe(0);
      expect(harness.store.projects.size).toBe(0);
      expect(harness.store.repositories.size).toBe(0);
      // Global activity-agents survive (they aren't scoped to the client).
      expect(harness.store.activityAgents.size).toBe(SEEDED_ACTIVITIES.length);
    });
  });

  describe('GET /:id/delete-preview', () => {
    it('returns cascade counts for the full subtree', async () => {
      const res = await request(harness.app)
        .get(`/api/clients/${TEST_IDS.clientId}/delete-preview`)
        .set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toMatchObject({
        customers: 1,
        products: 1,
        projects: 1,
        repositories: 1,
        activityAgents: 0,
      });
    });
  });

  describe('GET /:id/customers', () => {
    it('returns paginated customers for the client', async () => {
      const res = await request(harness.app)
        .get(`/api/clients/${TEST_IDS.clientId}/customers`)
        .set(auth);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(1);
      expect(res.body.data[0].clientId).toBe(TEST_IDS.clientId);
    });
  });
});
