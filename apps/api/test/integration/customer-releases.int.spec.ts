import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { FakePeopleStore } from '../../src/organization/core/ports/__fakes__/FakePeopleStore.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import { buildTestApp, resetAllPorts, TEST_IDS } from './_setup.js';

afterEach(resetAllPorts);
const { repositoryId, projectId } = TEST_IDS;
const operator = { 'x-test-user': 'auth0|operator' };
const HELD = 'a'.repeat(40);
const LATER = 'b'.repeat(40);
const MISSING = 'c'.repeat(40);
const path = `/api/repositories/${repositoryId}/customer-releases`;

interface Release {
  id: string;
  repositoryId: string;
  commit: string;
  source: string;
  by: string;
  at: string;
}

async function setup() {
  const people = new FakePeopleStore();
  await people.bootstrap(['auth0|operator']);
  const h = buildTestApp(people);
  const http = request(h.app);
  const git = getGitService() as FakeGitService;
  git.recordCommit(repositoryId, HELD);
  git.recordCommit(repositoryId, LATER, [HELD]);
  const as = async (subject: string, role: string) => {
    const added = await http
      .post('/api/people')
      .set(operator)
      .send({ name: subject, identities: [{ provider: 'auth0', subject }] })
      .expect(201);
    const { id } = (added.body as { data: { id: string } }).data;
    await http
      .post(`/api/people/${id}/grants`)
      .set(operator)
      .send({ role, place: { kind: 'project', id: projectId } })
      .expect(201);
    return { 'x-test-user': subject };
  };
  return { h, http, as };
}

describe('/api/repositories/{id}/customer-releases', () => {
  it('lets a Delivery operator mark a repository released up to a commit, once, on the record', async () => {
    const { h, http, as } = await setup();
    const engineer = await as('auth0|engineer', 'engineer');
    const made = await http
      .post(path)
      .set(engineer)
      .send({ commit: HELD.toUpperCase() })
      .expect(201);
    const release = (made.body as { data: Release }).data;
    expect(release).toEqual({
      id: expect.any(String) as string,
      repositoryId,
      commit: HELD,
      source: 'operator',
      by: 'auth0|engineer',
      at: expect.any(String) as string,
    });
    const again = await http.post(path).set(operator).send({ commit: HELD }).expect(200);
    expect((again.body as { data: Release }).data).toEqual(release);
    await http.post(path).set(operator).send({ commit: LATER }).expect(201);
    const listed = await http.get(path).set(engineer).expect(200);
    const { releases } = (listed.body as { data: { releases: Release[] } }).data;
    expect(releases.map((entry) => entry.commit)).toEqual([HELD, LATER]);
    expect(h.audit.ofType('customer_release.marked')).toEqual([
      {
        type: 'customer_release.marked',
        subject: { ownerFeature: 'customer-releases', ownerId: release.id },
        payload: { by: 'auth0|engineer', repositoryId, commit: HELD, source: 'operator' },
      },
      expect.objectContaining({ payload: expect.objectContaining({ commit: LATER }) as unknown }),
    ]);
  });

  it('refuses a commit the repository does not hold, a short sha, and a person who may not', async () => {
    const { h, http, as } = await setup();
    const requester = await as('auth0|requester', 'requester');
    const refused = await http.post(path).set(operator).send({ commit: MISSING }).expect(422);
    expect((refused.body as { error: { code: string } }).error.code).toBe('UNKNOWN_COMMIT');
    await http.post(path).set(operator).send({ commit: 'abc1234' }).expect(400);
    await http.post(path).set(requester).send({ commit: HELD }).expect(403);
    await http.get(path).set(requester).expect(200);
    const listed = await http.get(path).set(operator).expect(200);
    expect((listed.body as { data: { releases: Release[] } }).data.releases).toEqual([]);
    expect(h.audit.ofType('customer_release.marked')).toEqual([]);
  });
});
