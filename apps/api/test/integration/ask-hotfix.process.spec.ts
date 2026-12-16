/* eslint-disable security/detect-non-literal-fs-filename -- Fixture paths derive only from this spec’s mkdtemp root and fixed file names. */
// Real git is the subject: independent branch/worktree, commit/push, ownership, and fingerprint
// fencing. The host PR client is a fake and no external repository or service is contacted.

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAskFormatter } from '../../src/change-requests/core/ports/__fakes__/FakeAskWorkspace.js';
import type {
  AskHotfixRequest,
  AskSandboxLease,
} from '../../src/change-requests/core/ports/AskWorkspace.port.js';
import { GitAskHotfix } from '../../src/change-requests/infrastructure/git/GitAskHotfix.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import {
  askHotfixContract,
  askHotfixFormatContract,
} from '../port-contracts/ask-workspace/contracts.js';

const CR = '11111111-1111-4111-8111-111111111111';
const CONVERSATION = '22222222-2222-4222-8222-222222222222';
let scratch: string;
let svc: SimpleGitService;
let hotfix: GitAskHotfix;
let hotfixDeps: ConstructorParameters<typeof GitAskHotfix>[0];
let request: AskHotfixRequest;
let original: string;
const ignoreLeaseEvent = (): void => {
  /* This injected test lease has no lifecycle of its own. */
};
const ignoreGrant = (): (() => void) => ignoreLeaseEvent;

const makeLease = (): AskSandboxLease => ({
  lost: new AbortController().signal,
  timings: { ladderMs: 100 },
  currentGrantMs: () => 1000,
  onGrant: ignoreGrant,
  adopt: ignoreLeaseEvent,
  assertHeld: () => Promise.resolve(),
  release: () => Promise.resolve(true),
  expireNow: () => Promise.resolve(),
});

beforeEach(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'ask-hotfix-'));
  const source = path.join(scratch, 'source');
  const seed = path.join(scratch, 'seed');
  await Promise.all([mkdir(source), mkdir(seed)]);
  const git = simpleGit(seed);
  await git.init(['-b', 'main']);
  await git.addConfig('user.name', 'Fixture');
  await git.addConfig('user.email', 'fixture@example.invalid');
  await writeFile(path.join(seed, 'file.ts'), 'original\n');
  await git.add('.');
  await git.commit('fixture');
  const auth = new FakeGitAuthProvider();
  svc = new SimpleGitService(
    source,
    auth,
    () => Promise.resolve('repos/target'),
    () => Promise.resolve('cr-fixture'),
    undefined,
    'test',
  );
  await svc.ensureBareClone('repo', seed);
  original = (await svc.createWorktree('repo', CR, 'feature/cr-fixture', 'main')).path;
  hotfixDeps = {
    git: svc,
    auth,
    sourceRoot: source,
    stack: 'test',
    repositoryRoot: () => Promise.resolve('repos/target'),
    lease: () => Promise.resolve(makeLease()),
    fixCommands: () => Promise.resolve([]),
    formatter: new FakeAskFormatter(),
  };
  hotfix = new GitAskHotfix(hotfixDeps);
  request = {
    repositoryId: 'repo',
    repositoryUrl: seed,
    targetBranch: 'main',
    changeRequestId: CR,
    conversationId: CONVERSATION,
    operation: 'edit',
    edits: [{ path: 'file.ts', content: 'fixed\n' }],
    reason: 'The person requested this repair.',
  };
});
afterEach(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('Ask hotfix lane on a real temporary repository', () => {
  it('edits/commits/pushes its own hotfix branch and leaves the CR and target branch untouched', async () => {
    const before = await svc.headSha('repo', 'main');
    const edit = await hotfix.run(request);
    expect(edit.branch).toMatch(/^hotfix\//);
    expect(await readFile(path.join(original, 'file.ts'), 'utf8')).toBe('original\n');
    const committed = await hotfix.run(
      { ...request, operation: 'commit', edits: [], message: 'Repair the gate' },
      await hotfix.inspect(request),
    );
    expect(committed.head).not.toBe(before);
    await hotfix.run({ ...request, operation: 'push', edits: [] }, committed);
    expect(await svc.remoteHead('repo', request.repositoryUrl, committed.branch)).toBe(
      committed.head,
    );
    expect(await svc.headSha('repo', 'main')).toBe(before);
    expect(await simpleGit(original).raw(['status', '--porcelain'])).toBe('');
  });

  it('refuses a changed approval fingerprint and an uncommitted push', async () => {
    await hotfix.run(request);
    const approved = await hotfix.inspect(request);
    await hotfix.run({ ...request, edits: [{ path: 'second.ts', content: 'another edit\n' }] });
    await expect(
      hotfix.run({ ...request, operation: 'commit', edits: [], message: 'Stale' }, approved),
    ).rejects.toThrow('changed after approval');
    await expect(hotfix.run({ ...request, operation: 'push', edits: [] })).rejects.toThrow(
      'Commit the hotfix edits',
    );
    expect(await readFile(path.join(original, 'file.ts'), 'utf8')).toBe('original\n');
  });

  it('opens a PR through the host port and never requests a merge', async () => {
    const opened: unknown[] = [];
    const merge = vi.fn();
    const auth = new FakeGitAuthProvider();
    const client = await auth.getClient();
    const source = path.join(scratch, 'source');
    const host = new GitAskHotfix({
      git: {
        snapshotWorkingTree: svc.snapshotWorkingTree.bind(svc),
        worktreeLockOwner: svc.worktreeLockOwner.bind(svc),
        ensureBareClone: svc.ensureBareClone.bind(svc),
        commitAll: svc.commitAll.bind(svc),
        pushBranch: svc.pushBranch.bind(svc),
        remoteHead: (_id, _url, branch) => svc.headSha('repo', branch),
      },
      auth: {
        getToken: () => auth.getToken(),
        getAuthenticatedUrl: (url) => auth.getAuthenticatedUrl(url),
        getClient: () =>
          Promise.resolve({
            ...client,
            createPullRequest: (args) => {
              opened.push(args);
              return Promise.resolve({ number: 1, id: 1, url: 'https://example.invalid/pr/1' });
            },
            mergePullRequest: merge,
          }),
      },
      sourceRoot: source,
      stack: 'test',
      repositoryRoot: () => Promise.resolve('repos/target'),
      lease: () => Promise.resolve(makeLease()),
      fixCommands: () => Promise.resolve([]),
      formatter: new FakeAskFormatter(),
    });
    await host.run(request);
    await host.run({ ...request, operation: 'commit', edits: [], message: 'Repair' });
    const result = await host.run({
      ...request,
      repositoryUrl: 'https://github.com/acme/fixture.git',
      operation: 'open_pr',
      edits: [],
      title: 'Repair the gate',
    });
    expect(result.prUrl).toBe('https://example.invalid/pr/1');
    expect(opened).toEqual([
      expect.objectContaining({ head: expect.stringMatching(/^hotfix\//), base: 'main' }),
    ]);
    expect(merge).not.toHaveBeenCalled();
  });
});

askHotfixContract('git adapter', () => Promise.resolve({ subject: hotfix, request }));
askHotfixFormatContract('git adapter', ({ commands, formatter }) =>
  Promise.resolve({
    subject: new GitAskHotfix({
      ...hotfixDeps,
      fixCommands: () => Promise.resolve(commands),
      formatter,
    }),
    request,
  }),
);
