import { repositorySchema } from '@rogo/api-schemas';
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

describe('/api/repositories', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('lists repositories', async () => {
    const res = await request(harness.app).get('/api/repositories').set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    for (const r of res.body.data as unknown[]) repositorySchema.parse(r);
  });

  it('serves one repository by id', async () => {
    const res = await request(harness.app)
      .get(`/api/repositories/${TEST_IDS.repositoryId}`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(TEST_IDS.repositoryId);
    expect(res.body.data.defaultBranch).toBe('develop');
  });

  it('creates a repository scoped to a project', async () => {
    const res = await request(harness.app).post('/api/repositories').set(auth).send({
      projectId: TEST_IDS.projectId,
      name: 'Another Repo',
      repoUrl: 'https://example.com/another.git',
    });
    expect(res.status).toBe(201);
    expect(res.body.data.defaultBranch).toBe('develop');
  });

  it('rejects create with malformed body (missing repoUrl)', async () => {
    const res = await request(harness.app)
      .post('/api/repositories')
      .set(auth)
      .send({ projectId: TEST_IDS.projectId, name: 'Bad' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
  });

  it('rejects create with malformed body (missing projectId)', async () => {
    const res = await request(harness.app)
      .post('/api/repositories')
      .set(auth)
      .send({ name: 'no parent', repoUrl: 'https://example.com/r.git' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    expect(harness.store.repositories.size).toBe(1);
  });

  it('does NOT expose a delete-preview endpoint (Repository has no preview)', async () => {
    const res = await request(harness.app)
      .get(`/api/repositories/${TEST_IDS.repositoryId}/delete-preview`)
      .set(auth);
    // No route mounted for this path — Express returns 404.
    expect(res.status).toBe(404);
  });

  it('updates the repository', async () => {
    const res = await request(harness.app)
      .put(`/api/repositories/${TEST_IDS.repositoryId}`)
      .set(auth)
      .send({ defaultBranch: 'main' });
    expect(res.status).toBe(200);
    expect(res.body.data.defaultBranch).toBe('main');
  });

  it('serves the compiled area map from the default-branch listing', async () => {
    harness.store.branchFiles.set(
      `${TEST_IDS.repositoryId}:develop`,
      new Map([
        ['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Root.\nrisk: low\n'],
        ['src/_rogo/policy.yaml', 'functionalArea: engine\nname: Engine\npurpose: The engine.\n'],
        ['src/main.ts', 'code'],
      ]),
    );
    const res = await request(harness.app)
      .get(`/api/repositories/${TEST_IDS.repositoryId}/area-map`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data.areas.map((a: { area: string }) => a.area)).toEqual(['app', 'engine']);
    expect(res.body.data.areas[1].risk).toBe('low');
    expect(res.body.data.warnings).toEqual([]);
  });

  it('area map for a repo with no policy files is empty, not an error', async () => {
    const res = await request(harness.app)
      .get(`/api/repositories/${TEST_IDS.repositoryId}/area-map`)
      .set(auth);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    });
  });

  it('delete removes the repository and its scoped activity-agents', async () => {
    // Add an assignment scoped to this repository first.
    await request(harness.app).put('/api/activity-assignments').set(auth).send({
      activityType: 'developer',
      agentId: TEST_IDS.nullAgentId,
      scopeLevel: 'repository',
      scopeId: TEST_IDS.repositoryId,
    });
    expect(harness.store.activityAgents.size).toBe(SEEDED_ACTIVITIES.length + 1);

    const res = await request(harness.app)
      .delete(`/api/repositories/${TEST_IDS.repositoryId}`)
      .set(auth);
    expect(res.status).toBe(204);
    expect(harness.store.repositories.size).toBe(0);
    expect(harness.store.activityAgents.size).toBe(SEEDED_ACTIVITIES.length);
    const after = await request(harness.app)
      .get(`/api/repositories/${TEST_IDS.repositoryId}`)
      .set(auth);
    expect(after.status).toBe(404);
  });
});
