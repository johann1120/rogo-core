import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as crPort from '../../../src/change-requests/core/ports/ChangeRequestService.port.js';
import * as deliveredTree from '../../../src/change-requests/core/review-protocol/delivered-tree.js';
import { runningPhaseWork } from '../../../src/change-requests/core/scope/phase-work.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import * as gitPort from '../../../src/shared/core/ports/GitService.port.js';

const target = {
  changeRequestId: 'cr-1',
  worktreePath: '/fake/wt',
  crDocsDir: '/fake/wt/_rogo/change-requests/CR-1',
};

describe("the running phase's work, read from the tree", () => {
  let git: FakeGitService;
  const calls: { exclude?: readonly string[] }[] = [];

  beforeEach(() => {
    git = new FakeGitService(createInMemoryStore());
    calls.length = 0;
    vi.spyOn(gitPort, 'getGitService').mockReturnValue(git);
    vi.spyOn(crPort, 'getChangeRequestService').mockReturnValue({
      findById: () =>
        Promise.resolve({ id: 'cr-1', repositoryId: 'repo-1', featureBranchName: 'cr/1' }),
    } as unknown as ReturnType<typeof crPort.getChangeRequestService>);
    vi.spyOn(deliveredTree, 'deliveryExclusionOf').mockResolvedValue(['.env.checks']);
    vi.spyOn(git, 'worktreeExists').mockResolvedValue(true);
    vi.spyOn(git, 'headSha').mockResolvedValue('head-sha');
    vi.spyOn(git, 'snapshotWorkingTree').mockImplementation((_path, options) => {
      calls.push({ ...(options?.exclude !== undefined && { exclude: options.exclude }) });
      return Promise.resolve('tree-now');
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('compares the phase start with the tree now, without the delivery-only paths and the CR exports', async () => {
    const diff = vi.spyOn(git, 'diffTrees').mockResolvedValue([
      { path: 'src/a.ts', status: 'modified' },
      { path: 'src/untracked.ts', status: 'added' },
      { path: '_rogo/change-requests/CR-1/steps/developer/result.json', status: 'added' },
    ]);
    const work = await runningPhaseWork(target);
    expect(diff).toHaveBeenCalledWith('/fake/wt', 'head-sha', 'tree-now');
    expect(calls).toEqual([{ exclude: ['.env.checks'] }]);
    expect(work).toEqual({
      from: 'head-sha',
      tree: 'tree-now',
      changes: [
        { path: 'src/a.ts', status: 'modified' },
        { path: 'src/untracked.ts', status: 'added' },
      ],
    });
  });

  it('is unread, never empty, when the phase has no start or git cannot answer', async () => {
    vi.spyOn(git, 'headSha').mockResolvedValue(null);
    expect(await runningPhaseWork(target)).toBeNull();
    vi.spyOn(git, 'headSha').mockResolvedValue('head-sha');
    vi.spyOn(git, 'diffTrees').mockRejectedValue(new Error('bad object'));
    expect(await runningPhaseWork(target)).toBeNull();
  });
});
