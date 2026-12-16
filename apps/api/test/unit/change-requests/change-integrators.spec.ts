// cr-test-must-not-merge Phase 1 — `IntegrateParams.merge` decides whether an
// integrator lands the branch. With `merge: false` the GitHub integrator
// pushes and opens the PR but never calls merge; the local integrator pushes
// the feature branch and never merges. With `merge: true` both behave as
// before. Offline: FakeGitService for git, an inline recording client for
// the GitHub REST calls. Either one lands the change request as ONE commit
// (_plans/cr-lands-as-one-commit.md 2.1–2.3): a local squash, or a GitHub
// squash merge, saying what landingCommitMessage says.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gitLimitsOf } from '../../../src/change-requests/core/domain/git-limits.js';
import { GitHubIntegrator } from '../../../src/change-requests/infrastructure/git/GitHubIntegrator.js';
import { LocalGitIntegrator } from '../../../src/change-requests/infrastructure/git/LocalGitIntegrator.js';
import { getLogger } from '../../../src/logger.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import {
  createInMemoryStore,
  worktreeKey,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import type {
  AuthenticatedGitClient,
  IGitAuthProvider,
} from '../../../src/shared/core/ports/GitAuthProvider.port.js';

const REPO_ID = 'repo-1';
const CR_ID = 'cr-1';
const FEATURE = 'feature/cr-1-thing';
const TARGET = 'main';
const GITHUB_URL = 'https://github.com/acme/widgets.git';
const LOCAL_URL = 'file:///data/fixtures/sample.git';

// A worktree with one commit so `commitsAhead` reports the branch is ahead.
async function gitWithOneCommit(): Promise<{
  git: FakeGitService;
  store: ReturnType<typeof createInMemoryStore>;
}> {
  const store = createInMemoryStore();
  const git = new FakeGitService(store);
  await git.createWorktree(REPO_ID, CR_ID, FEATURE, TARGET);
  const wt = store.worktrees.get(worktreeKey(REPO_ID, CR_ID));
  if (wt === undefined) throw new Error('worktree not seeded');
  wt.headSha = 'a'.repeat(40);
  return { git, store };
}

type MergeParams = Parameters<AuthenticatedGitClient['mergePullRequest']>[0];

interface RecordingClient extends AuthenticatedGitClient {
  calls: string[];
  merges: MergeParams[];
}

function recordingClient(): RecordingClient {
  const calls: string[] = [];
  const merges: MergeParams[] = [];
  return {
    calls,
    merges,
    createPullRequest: (p) => {
      calls.push(`createPullRequest ${p.head}→${p.base}`);
      return Promise.resolve({ number: 7, url: 'https://github.com/acme/widgets/pull/7', id: 1 });
    },
    mergePullRequest: (p) => {
      calls.push(`mergePullRequest #${String(p.pullNumber)}`);
      merges.push(p);
      return Promise.resolve({ sha: 'b'.repeat(40) });
    },
    closePullRequest: (p) => {
      calls.push(`closePullRequest #${String(p.pullNumber)}`);
      return Promise.resolve();
    },
    getFileContent: () => Promise.resolve(null),
    findPullRequest: () => Promise.resolve(null),
    listCheckRuns: () => Promise.resolve([]),
  };
}

function authWith(client: AuthenticatedGitClient): IGitAuthProvider {
  return {
    getToken: () => Promise.resolve('t'),
    getAuthenticatedUrl: (url) => Promise.resolve(url),
    getClient: () => Promise.resolve(client),
  };
}

const baseParams = {
  changeRequestId: CR_ID,
  repoId: REPO_ID,
  featureBranch: FEATURE,
  targetBranch: TARGET,
  title: '[CR-1] thing',
  body: 'body',
  crNumber: 1,
  crTitle: 'thing',
  phaseSummaries: ['Phase 1: Storage', 'Phase 2: API'],
  limits: gitLimitsOf(null),
};

describe('GitHubIntegrator — merge flag', () => {
  it('merge: false → pushes the branch, opens the PR, never merges', async () => {
    const { git, store } = await gitWithOneCommit();
    const client = recordingClient();
    const integrator = new GitHubIntegrator(git, authWith(client));

    const result = await integrator.integrate({ ...baseParams, repoUrl: GITHUB_URL, merge: false });

    expect(store.pushedBranches.has(`${REPO_ID}:${FEATURE}`)).toBe(true);
    expect(git.pushCalls[0]?.options.retry).toEqual(baseParams.limits.push);
    expect(client.calls).toEqual([`createPullRequest ${FEATURE}→${TARGET}`]);
    expect(result).toEqual({
      merged: false,
      prUrl: 'https://github.com/acme/widgets/pull/7',
      mergeSha: null,
      note: 'PR left open: merge not requested',
    });
  });

  it('merge: true → opens the PR and merges it', async () => {
    const { git } = await gitWithOneCommit();
    const client = recordingClient();
    const integrator = new GitHubIntegrator(git, authWith(client));

    const result = await integrator.integrate({ ...baseParams, repoUrl: GITHUB_URL, merge: true });

    expect(client.calls).toEqual([`createPullRequest ${FEATURE}→${TARGET}`, 'mergePullRequest #7']);
    expect(result.merged).toBe(true);
    expect(result.mergeSha).toBe('b'.repeat(40));
    expect(result.prUrl).toBe('https://github.com/acme/widgets/pull/7');
  });

  it('merges as a squash: one commit titled `[CR-N] <title>`, the phases and the PR in its body', async () => {
    const { git } = await gitWithOneCommit();
    const client = recordingClient();
    const integrator = new GitHubIntegrator(git, authWith(client));

    await integrator.integrate({ ...baseParams, repoUrl: GITHUB_URL, merge: true });

    expect(client.merges).toEqual([
      {
        owner: 'acme',
        repo: 'widgets',
        pullNumber: 7,
        mergeMethod: 'squash',
        commitTitle: '[CR-1] thing',
        commitMessage:
          '- Phase 1: Storage\n- Phase 2: API\n\n' +
          'Pull request: https://github.com/acme/widgets/pull/7',
      },
    ]);
  });

  it('a change request with no phase summaries names only its PR in the squash body', async () => {
    const { git } = await gitWithOneCommit();
    const client = recordingClient();
    const integrator = new GitHubIntegrator(git, authWith(client));

    await integrator.integrate({
      ...baseParams,
      repoUrl: GITHUB_URL,
      merge: true,
      phaseSummaries: [],
    });

    expect(client.merges[0]?.commitMessage).toBe(
      'Pull request: https://github.com/acme/widgets/pull/7',
    );
  });

  it('nothing ahead → no push, no PR, whatever the flag says', async () => {
    const store = createInMemoryStore();
    const git = new FakeGitService(store);
    const client = recordingClient();
    const integrator = new GitHubIntegrator(git, authWith(client));

    const result = await integrator.integrate({ ...baseParams, repoUrl: GITHUB_URL, merge: false });

    expect(client.calls).toEqual([]);
    expect(store.pushedBranches.size).toBe(0);
    expect(result.note).toBe('no changes to integrate');
  });

  it.each([
    1, 3, 5,
  ])('uses the supplied frozen merge allowance: %i attempts', async (mergeAttempts) => {
    const { git } = await gitWithOneCommit();
    const client = recordingClient();
    const merge = vi.spyOn(client, 'mergePullRequest').mockRejectedValue(new Error('not ready'));
    const integrator = new GitHubIntegrator(git, authWith(client));
    const result = await integrator.integrate({
      ...baseParams,
      repoUrl: GITHUB_URL,
      merge: true,
      limits: { ...baseParams.limits, mergeAttempts, mergeBackoffMs: 0 },
    });
    expect(merge).toHaveBeenCalledTimes(mergeAttempts);
    expect(result).toMatchObject({ merged: false, note: 'PR left open: not ready' });
    expect(git.pushCalls[0]?.options.retry).toEqual(baseParams.limits.push);
  });
});

// run-logging 7.4: every failed merge attempt is a line of its own, with its error and what
// GitHub answered (status, body) — not only the last message, folded into the note. The lines are
// read off the base logger's stream, as in logger-errors.spec.ts.
describe('GitHubIntegrator — each merge attempt is logged', () => {
  type Line = Record<string, unknown>;
  const base = getLogger() as unknown as Record<symbol, unknown>;
  const logger = getLogger();
  let original: unknown;
  let level: string;
  let lines: Line[];
  beforeEach(() => {
    lines = [];
    level = logger.level;
    logger.level = 'debug';
    original = base[pino.symbols.streamSym];
    base[pino.symbols.streamSym] = {
      write: (chunk: string) => {
        lines.push(JSON.parse(chunk) as Line);
      },
    };
  });
  afterEach(() => {
    base[pino.symbols.streamSym] = original;
    logger.level = level;
  });

  it('logs each failed attempt with its error and GitHub body, then the PR left open, in the CR frame', async () => {
    const { git } = await gitWithOneCommit();
    const client = recordingClient();
    const refusal = Object.assign(new Error('Pull Request is not mergeable'), {
      status: 405,
      response: { data: { message: 'Pull Request is not mergeable', documentation_url: 'x' } },
    });
    vi.spyOn(client, 'mergePullRequest').mockRejectedValue(refusal);
    const integrator = new GitHubIntegrator(git, authWith(client));

    await integrator.integrate({
      ...baseParams,
      repoUrl: GITHUB_URL,
      merge: true,
      limits: { ...baseParams.limits, mergeAttempts: 2, mergeBackoffMs: 0 },
    });

    const attempts = lines.filter(
      (line) => line['msg'] === 'integrator.github.merge_attempt_failed',
    );
    expect(attempts.map((line) => line['attempt'])).toEqual([1, 2]);
    for (const line of attempts) {
      expect(line['level']).toBe('warn');
      expect(line['changeRequestId']).toBe(CR_ID);
      expect(line['status']).toBe(405);
      expect(line['evidence']).toContain('Pull Request is not mergeable');
      expect((line['err'] as Line)['message']).toBe('Pull Request is not mergeable');
    }
    const open = lines.find((line) => line['msg'] === 'integrator.github.pr_left_open');
    expect(open).toMatchObject({ level: 'warn', changeRequestId: CR_ID, attempts: 2 });
    expect(lines.find((line) => line['msg'] === 'integrator.github.pr_opened')).toMatchObject({
      level: 'info',
      prNumber: 7,
    });
  });

  it('a merge that lands is one info line with its sha and attempts, and no warn', async () => {
    const { git } = await gitWithOneCommit();
    const integrator = new GitHubIntegrator(git, authWith(recordingClient()));

    await integrator.integrate({ ...baseParams, repoUrl: GITHUB_URL, merge: true });

    expect(lines.find((line) => line['msg'] === 'integrator.github.merged')).toMatchObject({
      level: 'info',
      changeRequestId: CR_ID,
      mergeSha: 'b'.repeat(40),
      attempts: 1,
    });
    expect(lines.filter((line) => line['level'] === 'warn')).toEqual([]);
  });
});

describe('LocalGitIntegrator — merge flag', () => {
  it('merge: false → pushes the feature branch only, records no merge', async () => {
    const { git, store } = await gitWithOneCommit();
    const integrator = new LocalGitIntegrator(git);

    const result = await integrator.integrate({ ...baseParams, repoUrl: LOCAL_URL, merge: false });

    expect(store.merges).toEqual([]);
    expect([...store.pushedBranches]).toEqual([`${REPO_ID}:${FEATURE}`]);
    expect(git.pushCalls[0]?.options.retry).toEqual(baseParams.limits.push);
    expect(result).toEqual({
      merged: false,
      prUrl: null,
      mergeSha: null,
      note: 'merge not requested',
    });
  });

  it('merge: true → squashes into the target as one commit and pushes the target', async () => {
    const { git, store } = await gitWithOneCommit();
    const integrator = new LocalGitIntegrator(git);

    const result = await integrator.integrate({ ...baseParams, repoUrl: LOCAL_URL, merge: true });

    expect(store.merges).toHaveLength(1);
    // The landing message, with no pull request: a local repo has none.
    expect(store.merges[0]).toMatchObject({
      sourceBranch: FEATURE,
      targetBranch: TARGET,
      message: '[CR-1] thing\n\n- Phase 1: Storage\n- Phase 2: API',
    });
    expect([...store.pushedBranches]).toEqual([`${REPO_ID}:${TARGET}`]);
    expect(git.pushCalls[0]?.options.retry).toEqual(baseParams.limits.push);
    expect(result.merged).toBe(true);
    expect(result.mergeSha).toBe(store.merges[0]?.sha);
  });
});
