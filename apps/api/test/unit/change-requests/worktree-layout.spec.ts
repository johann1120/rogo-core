// The on-disk layout, as `_plans/repo-managment/folder-structure.md` fixes it.
// These are the paths `git worktree add` writes absolutely into every worktree
// and the DB stores on `change_requests.worktree_path`, so a change here
// strands checkouts that already exist — that is why the shape is asserted
// literally rather than by re-deriving it from the same helpers.

import { describe, expect, it } from 'vitest';

import { crKey } from '../../../src/change-requests/core/deliverables/layout.js';
import {
  barePath,
  devBranch,
  devWorktreePath,
  repoEnvFile,
  worktreePath,
  worktreesRoot,
} from '../../../src/change-requests/core/domain/worktree-layout.js';

const ROOT = '/opt/_source';
const SLUG = 'shyfox/rogo/_repos/rogo-mvp';
const KEY = crKey(42, 'record-payments');

describe('worktree layout', () => {
  it("keeps a repo's env file under the product's environment folder, one per repo, never in the clone", () => {
    expect(repoEnvFile(ROOT, 'ncr/nexus/_repos/nexus-pipeline', 'local')).toBe(
      '/opt/_source/ncr/nexus/_local/nexus-pipeline/.env',
    );
    expect(repoEnvFile(ROOT, SLUG, 'prod')).toBe('/opt/_source/shyfox/rogo/_prod/rogo-mvp/.env');
    // A row from before `clonePath` has no product folder to hold one.
    expect(repoEnvFile(ROOT, 'repos/5f0c', 'local')).toBeNull();
  });

  it('puts the clone beside the edit repo, never inside it', () => {
    expect(barePath(ROOT, SLUG)).toBe('/opt/_source/shyfox/rogo/_repos/rogo-mvp.git');
    // The edit repo is the person's (R3.1, R7.5): nothing Rogo writes may land
    // under `_repos/rogo-mvp/` itself.
    expect(barePath(ROOT, SLUG).startsWith(`${ROOT}/${SLUG}/`)).toBe(false);
  });

  it('puts worktrees in a sibling folder, one per CR, named cr-<n>-<slug>', () => {
    expect(worktreesRoot(ROOT, SLUG)).toBe('/opt/_source/shyfox/rogo/_repos/rogo-mvp-worktrees');
    expect(worktreePath(ROOT, SLUG, KEY)).toBe(
      '/opt/_source/shyfox/rogo/_repos/rogo-mvp-worktrees/cr-42-record-payments',
    );
  });

  it("gives a developer a sibling worktree and their own branch, not Rogo's", () => {
    expect(devWorktreePath(ROOT, SLUG, KEY, 'johann')).toBe(
      '/opt/_source/shyfox/rogo/_repos/rogo-mvp-worktrees/cr-42-record-payments-johann',
    );
    // A sibling, so `syncFromOrigin` and CR cleanup cannot move HEAD or delete
    // uncommitted work under an open editor.
    expect(devWorktreePath(ROOT, SLUG, KEY, 'johann')).not.toBe(worktreePath(ROOT, SLUG, KEY));
    expect(devBranch(KEY, 'johann')).toBe('dev/johann/cr-42-record-payments');
  });

  it('separates two CRs of one repo, and one CR across two repos', () => {
    const other = crKey(43, 'record-payments');
    expect(worktreePath(ROOT, SLUG, other)).not.toBe(worktreePath(ROOT, SLUG, KEY));
    expect(worktreePath(ROOT, 'shyfox/rogo/_repos/rogo-admin', KEY)).not.toBe(
      worktreePath(ROOT, SLUG, KEY),
    );
  });

  it('derives every path from the root it is given — no literal source root', () => {
    // D7: the source root is one configured value per box. Moving it is moving
    // the folder and changing the value, so nothing here may pin it.
    expect(barePath('/srv/code', SLUG)).toBe('/srv/code/shyfox/rogo/_repos/rogo-mvp.git');
    expect(worktreePath('/srv/code', SLUG, KEY)).toBe(
      '/srv/code/shyfox/rogo/_repos/rogo-mvp-worktrees/cr-42-record-payments',
    );
  });
});
