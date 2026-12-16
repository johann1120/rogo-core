// What a target repository keeps of a change request's records is a code commit of its own, and the
// CR folder is never among it (_plans/cr-lands-as-one-commit.md 2.4).
import { describe, expect, it } from 'vitest';

import { commitKeptRecords } from '../../../src/change-requests/core/deliverables/kept-records.js';
import type { CommitOptions } from '../../../src/shared/core/ports/GitService.port.js';

function recordingGit() {
  const calls: { message: string; options: CommitOptions }[] = [];
  return {
    calls,
    git: {
      commitAll: (_wt: string, message: string, options: CommitOptions = {}) => {
        calls.push({ message, options });
        return Promise.resolve({ committed: true, sha: 'k1' });
      },
    },
  };
}

const INPUT = {
  worktreePath: '/wt',
  repositoryId: 'repo-1',
  crNumber: 7,
  branch: 'feature/cr-7-x',
};

describe('commitKeptRecords', () => {
  it('commits the kept paths on the branch, the CR folder left out', async () => {
    const { git, calls } = recordingGit();
    const result = await commitKeptRecords(git, {
      ...INPUT,
      paths: [
        '_rogo/decisions/dm-1.md',
        'src/payments/_rogo/policy.yaml',
        '_rogo/change-requests/CR-7-x/design/design.md',
      ],
    });
    expect(result).toEqual({ committed: true, sha: 'k1' });
    expect(calls).toEqual([
      {
        message: '[CR-7] Design decisions and known facts',
        options: {
          paths: ['_rogo/decisions/dm-1.md', 'src/payments/_rogo/policy.yaml'],
          expectedBranch: 'feature/cr-7-x',
          repoId: 'repo-1',
        },
      },
    ]);
  });

  it('only CR-folder paths, or none: nothing to commit, git not asked', async () => {
    const { git, calls } = recordingGit();
    expect(
      await commitKeptRecords(git, {
        ...INPUT,
        paths: ['_rogo/change-requests/CR-7-x/steps/s/cycle-1/result.md', '_rogo/change-requests'],
      }),
    ).toEqual({ committed: false, sha: null });
    expect(await commitKeptRecords(git, { ...INPUT, paths: [] })).toEqual({
      committed: false,
      sha: null,
    });
    expect(calls).toEqual([]);
  });
});
