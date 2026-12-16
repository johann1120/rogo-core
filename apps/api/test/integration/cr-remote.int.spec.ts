// `cr_remote` (_plans/cr-assist-tool-limits.md, 5.4): a change request's branch here and on its
// remote, its pull request and the check runs on its head, in one read — on the fakes (the git
// port's `remoteHead`, the resolver's pull-request reader). The GitHub adapter has its own spec on a
// stubbed Octokit (pull-request-reader.spec.ts).

import { crRemoteResultSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { registerIntegratorResolver } from '../../src/change-requests/core/ports/ChangeIntegrator.port.js';
import type { OperationsSystem } from '../../src/change-requests/features/agent-interface/read-tools.js';
import { crRemote } from '../../src/change-requests/features/agent-interface/remote-tool.js';
import { getRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import {
  FakeChangeIntegrator,
  FakeIntegratorResolver,
  FakePullRequestReader,
} from '../../src/shared/core/ports/__fakes__/FakeChangeIntegrator.js';
import type { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { getGitService } from '../../src/shared/core/ports/GitService.port.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const OPS = { kind: 'system', id: 'ops-system', customerId: null } as unknown as OperationsSystem;
const BRANCH = 'rogo/cr-1-remote';
const HEAD = 'a'.repeat(40);

let h: TestHarness;
let reader: FakePullRequestReader;

beforeEach(() => {
  h = buildTestApp();
  reader = new FakePullRequestReader();
  registerIntegratorResolver(new FakeIntegratorResolver(new FakeChangeIntegrator(), reader));
});
afterEach(() => {
  resetAllPorts();
});

async function withBranch(): Promise<{ id: string; repoUrl: string; git: FakeGitService }> {
  const cr = await seedChangeRequest(h, { title: 'Remote', status: 'implementation' });
  const row = h.store.changeRequests.get(cr.id);
  if (row === undefined) throw new Error('no CR');
  h.store.changeRequests.set(cr.id, { ...row, featureBranchName: BRANCH });
  const git = getGitService() as FakeGitService;
  git.refs.set(BRANCH, HEAD);
  git.remoteHeads.set(`${TEST_IDS.repositoryId}:${BRANCH}`, HEAD);
  const repo = await getRepositoryService().findById(TEST_IDS.repositoryId);
  if (repo === null) throw new Error('no repository');
  return { id: cr.id, repoUrl: repo.repoUrl, git };
}

describe('cr_remote (5.4)', () => {
  it('branch heads, the open pull request and the checks on its head, in one read', async () => {
    const { id, repoUrl } = await withBranch();
    reader.answers.set(`${repoUrl}#${BRANCH}`, {
      pr: {
        number: 12,
        url: 'https://github.com/acme/widgets/pull/12',
        state: 'open',
        mergeable: true,
        reviewDecision: 'approved',
        draft: false,
      },
      checks: [
        { name: 'ci / test', status: 'completed', conclusion: 'failure', url: 'https://ci/1' },
        { name: 'ci / lint', status: 'completed', conclusion: 'success', url: null },
        { name: 'ci / e2e', status: 'in_progress', conclusion: null, url: null },
      ],
      headSha: HEAD,
    });
    const result = await crRemote(OPS, { changeRequestId: id });
    expect(crRemoteResultSchema.parse(result)).toEqual(result);
    expect(result).toEqual({
      says: `Its branch ${BRANCH} is at aaaaaaa, here and on the remote. Pull request #12 is open, mergeable, review approved: https://github.com/acme/widgets/pull/12. 3 check runs on its head: 1 not passed (ci / test): 1 still running.`,
      changeRequestId: id,
      branch: {
        name: BRANCH,
        local: HEAD,
        remote: HEAD,
        pushPending: null,
        remoteRead: 'read',
        remoteReason: null,
      },
      pullRequest: {
        number: 12,
        url: 'https://github.com/acme/widgets/pull/12',
        state: 'open',
        mergeable: true,
        reviewDecision: 'approved',
        draft: false,
        headSha: HEAD,
      },
      checks: [
        { name: 'ci / test', status: 'completed', conclusion: 'failure', url: 'https://ci/1' },
        { name: 'ci / lint', status: 'completed', conclusion: 'success', url: null },
        { name: 'ci / e2e', status: 'in_progress', conclusion: null, url: null },
      ],
      host: 'read',
      hostReason: null,
    });
    expect(reader.reads).toEqual([{ repoUrl, branch: BRANCH }]);
  });

  it('a host without pull requests (sample-repo is file://): none, no checks', async () => {
    const { id } = await withBranch();
    const result = await crRemote(OPS, { changeRequestId: id });
    expect(result).toMatchObject({ pullRequest: null, checks: [], host: 'read' });
    expect(result.says).toContain('It has no pull request. No check runs on its head.');
  });

  it('a host that does not answer: said, the branch still read', async () => {
    const { id } = await withBranch();
    reader.fails = new Error('GitHub answered 403 Resource not accessible by integration');
    const result = await crRemote(OPS, { changeRequestId: id });
    expect(result).toMatchObject({
      branch: { local: HEAD, remote: HEAD },
      pullRequest: null,
      checks: [],
      host: 'unreadable',
      hostReason: 'GitHub answered 403 Resource not accessible by integration',
    });
    expect(result.says).toContain(
      'Its pull request and checks could not be read: GitHub answered 403 Resource not accessible by integration.',
    );
  });

  it('no branch yet: nothing read from the host', async () => {
    const cr = await seedChangeRequest(h, { title: 'No branch' });
    const result = await crRemote(OPS, { changeRequestId: cr.id });
    expect(result).toEqual({
      says: 'It has no branch yet: nothing is on its remote, and it has no pull request.',
      changeRequestId: cr.id,
      branch: null,
      pullRequest: null,
      checks: [],
      host: 'none',
      hostReason: null,
    });
    expect(reader.reads).toEqual([]);
  });

  it('a change request it does not know: 404', async () => {
    await expect(
      crRemote(OPS, { changeRequestId: '00000000-0000-4000-8000-0000000000ff' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});
