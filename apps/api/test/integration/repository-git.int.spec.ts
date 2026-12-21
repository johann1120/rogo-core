// A repository's git settings: the branch its change requests land on, who Rogo's commits are by,
// the folder its CR branches are cut under — read and changed at /api/repositories/:id/git, every
// other setting kept.
import { repositoryGitSchema } from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const path = `/api/repositories/${TEST_IDS.repositoryId}/git`;

describe('/api/repositories/:id/git', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  it('reads the defaults: lands on develop, Rogo Bot, feature/', async () => {
    const res = await request(harness.app).get(path).set(auth);
    expect(res.status).toBe(200);
    expect(repositoryGitSchema.parse(res.body.data)).toEqual({
      repositoryId: TEST_IDS.repositoryId,
      targetBranch: 'develop',
      authorName: null,
      authorEmail: null,
      crBranchPrefix: 'feature',
      allowDirectMerge: true,
    });
  });

  it('changes them, keeping every other setting', async () => {
    await getRepositoryService().update(TEST_IDS.repositoryId, {
      settings: { verification: { envPath: '.env' } },
    });
    const res = await request(harness.app).put(path).set(auth).send({
      targetBranch: 'feature/lloyds-develop',
      authorName: 'Johann',
      authorEmail: 'johann@shyfox.ai',
      crBranchPrefix: 'johann',
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      repositoryId: TEST_IDS.repositoryId,
      targetBranch: 'feature/lloyds-develop',
      authorName: 'Johann',
      authorEmail: 'johann@shyfox.ai',
      crBranchPrefix: 'johann',
      allowDirectMerge: true,
    });
    const repo = await getRepositoryService().findById(TEST_IDS.repositoryId);
    expect(repo?.defaultBranch).toBe('feature/lloyds-develop');
    expect(repo?.settings).toEqual({
      verification: { envPath: '.env' },
      git: { crBranchPrefix: 'johann', authorName: 'Johann', authorEmail: 'johann@shyfox.ai' },
    });

    // Name and email both cleared: Rogo Bot again.
    const cleared = await request(harness.app).put(path).set(auth).send({
      targetBranch: 'develop',
      authorName: '',
      authorEmail: null,
      crBranchPrefix: 'feature',
    });
    expect(cleared.body.data).toMatchObject({ authorName: null, authorEmail: null });
  });

  it('turns direct merge off and on, and a change that leaves it out keeps it', async () => {
    const body = {
      targetBranch: 'develop',
      authorName: null,
      authorEmail: null,
      crBranchPrefix: 'feature',
    };
    const off = await request(harness.app)
      .put(path)
      .set(auth)
      .send({ ...body, allowDirectMerge: false });
    expect(off.status).toBe(200);
    expect(off.body.data).toMatchObject({ allowDirectMerge: false });
    expect((await getRepositoryService().findById(TEST_IDS.repositoryId))?.allowDirectMerge).toBe(
      false,
    );

    const kept = await request(harness.app).put(path).set(auth).send(body);
    expect(kept.body.data).toMatchObject({ allowDirectMerge: false });

    const on = await request(harness.app)
      .put(path)
      .set(auth)
      .send({ ...body, allowDirectMerge: true });
    expect(on.body.data).toMatchObject({ allowDirectMerge: true });
    expect((await getRepositoryService().findById(TEST_IDS.repositoryId))?.allowDirectMerge).toBe(
      true,
    );
  });

  it('refuses what git could not carry, naming each field, and changes nothing', async () => {
    const res = await request(harness.app).put(path).set(auth).send({
      targetBranch: 'a..b',
      authorName: 'Johann',
      authorEmail: null,
      crBranchPrefix: '/johann',
    });
    expect(res.status).toBe(422);
    expect(
      Object.keys(res.body.error.details.fields as object).toSorted((a, b) => a.localeCompare(b)),
    ).toEqual(['authorEmail', 'crBranchPrefix', 'targetBranch']);
    const repo = await getRepositoryService().findById(TEST_IDS.repositoryId);
    expect(repo?.defaultBranch).toBe('develop');
  });

  it('an unknown repository is a 404', async () => {
    const res = await request(harness.app)
      .get('/api/repositories/00000000-0000-4000-8000-000000000000/git')
      .set(auth);
    expect(res.status).toBe(404);
  });
});
