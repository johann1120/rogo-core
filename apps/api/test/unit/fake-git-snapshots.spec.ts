import { expect, it } from 'vitest';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

const REPO = 'repo-1';
const CR = 'cr-1';
const BRANCH = 'feature/cr-1';
const URL = 'file:///fixture.git';

it('publishes immutable SHA snapshots when a worktree fast-forwards from origin', async () => {
  const store = createInMemoryStore();
  const git = new FakeGitService(store);
  await git.createWorktree(REPO, CR, BRANCH, 'main');
  store.branchFiles.set(`${REPO}:${BRANCH}`, new Map([['docs/result.md', 'first']]));
  const first = await git.syncFromOrigin(REPO, URL, CR, BRANCH);
  if (first.sha === null) throw new Error('missing synchronized SHA');
  expect(await git.headSha(REPO, BRANCH)).toBe(first.sha);
  expect(await git.listFilesAtSha(REPO, first.sha, 'docs')).toEqual(['docs/result.md']);
  expect(await git.readFileAtSha(REPO, first.sha, 'docs/result.md')).toBe('first');

  store.branchFiles.set(`${REPO}:${BRANCH}`, new Map([['docs/result.md', 'second']]));
  const second = await git.syncFromOrigin(REPO, URL, CR, BRANCH);
  if (second.sha === null) throw new Error('missing second SHA');
  expect(second.sha).not.toBe(first.sha);
  expect(await git.readFileAtSha(REPO, second.sha, 'docs/result.md')).toBe('second');
  expect(await git.readFileAtSha(REPO, first.sha, 'docs/result.md')).toBe('first');
});

it('leaves an editor draft alone when the origin committed content has not changed', async () => {
  const store = createInMemoryStore();
  const git = new FakeGitService(store);
  const wt = await git.createWorktree(REPO, CR, BRANCH, 'main');
  store.branchFiles.set(`${REPO}:${BRANCH}`, new Map([['docs/result.md', 'committed']]));
  const first = await git.syncFromOrigin(REPO, URL, CR, BRANCH);
  await git.writeFile(wt.path, 'docs/result.md', 'editor draft');
  expect(await git.syncFromOrigin(REPO, URL, CR, BRANCH)).toEqual({
    updated: false,
    sha: first.sha,
  });
  expect(await git.readFile(REPO, CR, 'docs/result.md')).toBe('editor draft');
});

it('a scoped commit snapshots committed bytes without absorbing an out-of-scope editor draft', async () => {
  const git = new FakeGitService(createInMemoryStore());
  const wt = await git.createWorktree(REPO, CR, BRANCH, 'main');
  await git.writeFile(wt.path, 'docs/result.md', 'accepted');
  await git.writeFile(wt.path, 'src/code.ts', 'first');
  const first = await git.commitAll(wt.path, 'initial');
  await git.writeFile(wt.path, 'docs/result.md', 'uncommitted draft');
  await git.writeFile(wt.path, 'src/code.ts', 'second');
  const second = await git.commitAll(wt.path, 'source only', { paths: ['src/code.ts'] });
  if (first.sha === null || second.sha === null) throw new Error('commit missing');
  expect(await git.readFileAtSha(REPO, second.sha, 'docs/result.md')).toBe('accepted');
  expect(await git.readFileAtSha(REPO, second.sha, 'src/code.ts')).toBe('second');
  expect(await git.readFileAtSha(REPO, first.sha, 'src/code.ts')).toBe('first');
  expect(await git.readFile(REPO, CR, 'docs/result.md')).toBe('uncommitted draft');
});
