// The fake git service's look-only copies (_plans/subscription-fallback/codex-look-only-steps.md),
// held to the port's contract as the real one is in `look-only-copy.int.spec.ts`: a copy starts as
// the worktree, a write there is reported and never reaches the worktree, a commit or a stage there
// is reported, each copy is its own, removal is idempotent and `removeWorktree` sweeps the rest.

import { describe, expect, it } from 'vitest';

import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

const NOTHING = { paths: [], indexMoved: false, headMoved: false };

async function rig() {
  const git = new FakeGitService(createInMemoryStore());
  const wt = (await git.createWorktree('repo-1', 'cr-1', 'feature/cr-1', 'develop')).path;
  await git.writeFile(wt, 'src/a.ts', 'a');
  return { git, wt };
}

describe('the fake git service’s look-only copies', () => {
  it('starts as the worktree, reports a write there, and never reaches the worktree', async () => {
    const { git, wt } = await rig();
    const copy = await git.openLookOnlyCopy('repo-1', 'cr-1', 'copy-1');
    expect(copy.path).toBe(`${wt}.look-only/copy-1`);
    expect(await git.lookOnlyCopyChanges(copy)).toEqual(NOTHING);

    await git.writeFile(copy.path, 'src/a.ts', 'changed');
    await git.writeFile(copy.path, 'src/new.ts', 'created');
    expect(await git.lookOnlyCopyChanges(copy)).toEqual({
      paths: ['src/a.ts', 'src/new.ts'],
      indexMoved: false,
      headMoved: false,
    });
    expect(await git.readFile('repo-1', 'cr-1', 'src/a.ts')).toBe('a');
    expect(await git.readFile('repo-1', 'cr-1', 'src/new.ts')).toBeNull();
  });

  it('reports a commit and a stage, keeps each copy its own, and removes and sweeps them', async () => {
    const { git } = await rig();
    const one = await git.openLookOnlyCopy('repo-1', 'cr-1', 'copy-1');
    const two = await git.openLookOnlyCopy('repo-1', 'cr-1', 'copy-2');
    git.moveInLookOnlyCopy(one.path, 'head');
    git.moveInLookOnlyCopy(one.path, 'index');
    expect(await git.lookOnlyCopyChanges(one)).toEqual({
      paths: [],
      indexMoved: true,
      headMoved: true,
    });
    expect(await git.lookOnlyCopyChanges(two)).toEqual(NOTHING);

    await git.removeLookOnlyCopy(one);
    await git.removeLookOnlyCopy(one);
    expect(git.lookOnlyCopiesRemoved).toEqual([one.path, one.path]);
    await expect(git.lookOnlyCopyChanges(one)).rejects.toThrow(/no copy/);

    await git.removeWorktree('repo-1', 'cr-1', null);
    expect(git.lookOnlyCopies.size).toBe(0);
  });
});
