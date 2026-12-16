// A branch's pull request and checks (_plans/cr-assist-tool-limits.md, 5.3): the GitHub adapter on
// a stubbed Octokit (the App's client, `OctokitGitClient`), the local adapter answering none, and
// the integrator resolver deciding the host for both in one place.

import type { Octokit } from '@octokit/rest';
import { describe, expect, it } from 'vitest';
import { GitHubPullRequestReader } from '../../../src/change-requests/infrastructure/git/GitHubPullRequestReader.js';
import { IntegratorResolver } from '../../../src/change-requests/infrastructure/git/IntegratorResolver.js';
import { LocalPullRequestReader } from '../../../src/change-requests/infrastructure/git/LocalPullRequestReader.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { OctokitGitClient } from '../../../src/shared/infrastructure/git/GitHubAppAuthProvider.js';

const REPO_URL = 'https://github.com/acme/widgets.git';
const BRANCH = 'rogo/cr-7-ledger';
const HEAD = 'c'.repeat(40);

interface Asked {
  op: string;
  params: Record<string, unknown>;
}

// An Octokit with only the calls the reader makes, each recorded.
function stubOctokit(opts: {
  pulls: Record<string, unknown>[];
  pr?: Record<string, unknown>;
  reviews?: Record<string, unknown>[];
  checks?: Record<string, unknown>[] | 'not_found';
}): { octokit: Octokit; asked: Asked[] } {
  const asked: Asked[] = [];
  const answer = (op: string, data: unknown) => (params: Record<string, unknown>) => {
    asked.push({ op, params });
    return Promise.resolve({ data });
  };
  const octokit = {
    pulls: {
      list: answer('pulls.list', opts.pulls),
      get: answer('pulls.get', opts.pr ?? {}),
      listReviews: answer('pulls.listReviews', opts.reviews ?? []),
    },
    checks: {
      listForRef: (params: Record<string, unknown>) => {
        asked.push({ op: 'checks.listForRef', params });
        if (opts.checks === 'not_found') {
          return Promise.reject(Object.assign(new Error('Not Found'), { status: 404 }));
        }
        return Promise.resolve({ data: { check_runs: opts.checks ?? [] } });
      },
    },
  } as unknown as Octokit;
  return { octokit, asked };
}

function readerOn(octokit: Octokit): GitHubPullRequestReader {
  return new GitHubPullRequestReader({
    getClient: () => Promise.resolve(new OctokitGitClient(octokit)),
  });
}

describe('GitHubPullRequestReader', () => {
  it('an open pull request: its state, mergeable, review decision, and the checks on its head', async () => {
    const { octokit, asked } = stubOctokit({
      pulls: [{ number: 12 }],
      pr: {
        number: 12,
        html_url: 'https://github.com/acme/widgets/pull/12',
        state: 'open',
        merged_at: null,
        mergeable: true,
        draft: false,
        head: { sha: HEAD },
      },
      reviews: [
        { id: 1, user: { login: 'ada' }, state: 'CHANGES_REQUESTED' },
        { id: 2, user: { login: 'ada' }, state: 'APPROVED' },
        { id: 3, user: { login: 'bo' }, state: 'COMMENTED' },
      ],
      checks: [
        {
          name: 'ci / test',
          status: 'completed',
          conclusion: 'failure',
          html_url: 'https://github.com/acme/widgets/runs/1',
        },
        { name: 'ci / lint', status: 'in_progress', conclusion: null, html_url: null },
      ],
    });
    expect(await readerOn(octokit).forBranch({ repoUrl: REPO_URL }, BRANCH)).toEqual({
      pr: {
        number: 12,
        url: 'https://github.com/acme/widgets/pull/12',
        state: 'open',
        mergeable: true,
        // Ada's latest decides: approved.
        reviewDecision: 'approved',
        draft: false,
      },
      checks: [
        {
          name: 'ci / test',
          status: 'completed',
          conclusion: 'failure',
          url: 'https://github.com/acme/widgets/runs/1',
        },
        { name: 'ci / lint', status: 'in_progress', conclusion: null, url: null },
      ],
      headSha: HEAD,
    });
    expect(asked[0]).toEqual({
      op: 'pulls.list',
      params: {
        owner: 'acme',
        repo: 'widgets',
        head: `acme:${BRANCH}`,
        state: 'all',
        sort: 'created',
        direction: 'desc',
        per_page: 1,
      },
    });
    expect(asked.find((a) => a.op === 'checks.listForRef')?.params).toMatchObject({ ref: HEAD });
  });

  it('a merged one reads merged; changes asked by anyone decide the review', async () => {
    const { octokit } = stubOctokit({
      pulls: [{ number: 3 }],
      pr: {
        number: 3,
        html_url: 'u',
        state: 'closed',
        merged_at: '2026-11-05T10:00:00Z',
        mergeable: null,
        draft: false,
        head: { sha: HEAD },
      },
      reviews: [
        { id: 1, user: { login: 'ada' }, state: 'APPROVED' },
        { id: 2, user: { login: 'bo' }, state: 'CHANGES_REQUESTED' },
      ],
    });
    const read = await readerOn(octokit).forBranch({ repoUrl: REPO_URL }, BRANCH);
    expect(read.pr).toMatchObject({
      state: 'merged',
      mergeable: null,
      reviewDecision: 'changes_requested',
    });
  });

  it('no pull request: none, the checks read on the branch’s own head; a ref GitHub lacks has none', async () => {
    const { octokit, asked } = stubOctokit({ pulls: [], checks: 'not_found' });
    expect(await readerOn(octokit).forBranch({ repoUrl: REPO_URL }, BRANCH)).toEqual({
      pr: null,
      checks: [],
      headSha: null,
    });
    expect(asked.find((a) => a.op === 'checks.listForRef')?.params).toMatchObject({
      ref: `heads/${BRANCH}`,
    });
  });
});

describe('the host, decided once', () => {
  it('a GitHub repository reads through GitHub; a file:// one through the local adapter, which answers none', async () => {
    const resolver = new IntegratorResolver(
      new FakeGitService(createInMemoryStore()),
      new FakeGitAuthProvider(),
    );
    expect(resolver.pullRequestsFor(REPO_URL)).toBeInstanceOf(GitHubPullRequestReader);
    expect(resolver.pullRequestsFor('git@github.com:acme/widgets.git')).toBeInstanceOf(
      GitHubPullRequestReader,
    );
    const local = resolver.pullRequestsFor('file:///data/fixtures/sample-repo.git');
    expect(local).toBeInstanceOf(LocalPullRequestReader);
    expect(await local.forBranch({ repoUrl: 'file:///x.git' }, BRANCH)).toEqual({
      pr: null,
      checks: [],
      headSha: null,
    });
  });
});
