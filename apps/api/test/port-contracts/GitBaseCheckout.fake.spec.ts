import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import { gitBaseCheckoutContract } from './GitBaseCheckout.contract.js';

gitBaseCheckoutContract('FakeGitService', async () => {
  const store = createInMemoryStore();
  const git = new FakeGitService(store);
  const worktree = await git.createWorktree('repo-1', 'cr-1', 'feature/cr-1', 'develop');
  store.shaTrees.set('base-sha', new Map([['README.md', 'base\n']]));
  store.shaTrees.set('later-sha', new Map([['README.md', 'later\n']]));
  return {
    git,
    repoId: 'repo-1',
    crId: 'cr-1',
    branch: 'feature/cr-1',
    worktreePath: worktree.path,
    baseSha: 'base-sha',
    laterSha: 'later-sha',
    unknownSha: 'f'.repeat(40),
    present: (checkoutPath) => Promise.resolve(git.baseCheckouts.has(checkoutPath)),
    close: () => Promise.resolve(),
  };
});
