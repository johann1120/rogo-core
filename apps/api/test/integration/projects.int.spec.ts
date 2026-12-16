import { projectSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };

describe('/api/projects', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists projects', async () => {
    const res = await request(harness.app).get('/api/projects').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    for (const p of res.body.data as unknown[]) projectSchema.parse(p);
  });

  it('round-trips create → get → update → delete, and 404s after', async () => {
    const created = await request(harness.app)
      .post('/api/projects')
      .set(auth)
      .send({ productId: TEST_IDS.productId, name: 'Round Trip' });
    expect(created.status).toBe(201);
    expect(created.body.data.productId).toBe(TEST_IDS.productId);
    const id = created.body.data.id as string;

    const got = await request(harness.app).get(`/api/projects/${id}`).set(auth);
    expect(got.status).toBe(200);
    expect(got.body.data.id).toBe(id);
    projectSchema.parse(got.body.data);

    const updated = await request(harness.app)
      .put(`/api/projects/${id}`)
      .set(auth)
      .send({ description: 'updated by int' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.description).toBe('updated by int');

    expect((await request(harness.app).delete(`/api/projects/${id}`).set(auth)).status).toBe(204);
    expect((await request(harness.app).get(`/api/projects/${id}`).set(auth)).status).toBe(404);
  });

  it('400s on a malformed body (missing productId)', async () => {
    const res = await request(harness.app)
      .post('/api/projects')
      .set(auth)
      .send({ name: 'no parent' });
    expect(res.status).toBe(400);
    expect(harness.store.projects.size).toBe(1);
  });

  // The cascade is the fake project service's own (FakeProjectService.delete): Postgres's FK
  // cascade is adapter behaviour no fake-backed test reaches.
  it('lists a new child repository and cascade-deletes it with the project', async () => {
    const proj = await request(harness.app)
      .post('/api/projects')
      .set(auth)
      .send({ productId: TEST_IDS.productId, name: 'Parent' });
    const projId = proj.body.data.id as string;
    const repo = await request(harness.app)
      .post('/api/repositories')
      .set(auth)
      .send({ projectId: projId, name: 'child-repo', repoUrl: 'https://example.com/r.git' });
    expect(repo.status).toBe(201);
    const repoId = repo.body.data.id as string;

    const children = await request(harness.app)
      .get(`/api/projects/${projId}/repositories`)
      .set(auth);
    expect(children.status).toBe(200);
    expect((children.body.data as { id: string }[]).map((r) => r.id)).toEqual([repoId]);

    const preview = await request(harness.app)
      .get(`/api/projects/${projId}/delete-preview`)
      .set(auth);
    expect(preview.body.data).toMatchObject({ repositories: 1 });

    expect((await request(harness.app).delete(`/api/projects/${projId}`).set(auth)).status).toBe(
      204,
    );
    expect((await request(harness.app).get(`/api/repositories/${repoId}`).set(auth)).status).toBe(
      404,
    );
    // The seeded project's own repository is untouched.
    expect(
      (await request(harness.app).get(`/api/repositories/${TEST_IDS.repositoryId}`).set(auth))
        .status,
    ).toBe(200);
  });

  it('creates a project scoped to a product', async () => {
    const res = await request(harness.app)
      .post('/api/projects')
      .set(auth)
      .send({ productId: TEST_IDS.productId, name: 'New Project' });
    expect(res.status).toBe(201);
    expect(res.body.data.productId).toBe(TEST_IDS.productId);
  });

  it('previewDelete reports repository count only', async () => {
    const res = await request(harness.app)
      .get(`/api/projects/${TEST_IDS.projectId}/delete-preview`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ repositories: 1 });
    expect(res.body.data.projects).toBeUndefined();
  });

  it('lists repositories via the child endpoint', async () => {
    const res = await request(harness.app)
      .get(`/api/projects/${TEST_IDS.projectId}/repositories`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('Test Repository');
  });
});
