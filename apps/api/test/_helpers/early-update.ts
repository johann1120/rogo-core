import { vi } from 'vitest';
import type { EarlyUpdateDeps } from '../../src/change-requests/core/pipeline/early-update.js';
import type { ChangeRequest, Repository } from '../../src/shared/core/domain/types.js';
import { FakeCrStore } from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';
import type { MergeConflicts, WorktreeMerge } from '../../src/shared/core/ports/GitService.port.js';
import { ensureCr, TestBaseConflicts } from './store-records.js';

export function earlyUpdateRig(crId = 'early-update') {
  const memory = createInMemoryStore();
  ensureCr(memory, crId);
  const cr: ChangeRequest = {
    id: crId,
    repositoryId: 'repo',
    crNumber: 1,
    slug: crId,
    title: 'Keep payments current',
    description: null,
    status: 'implementation',
    kind: null,
    targetBranch: 'main',
    autoMerge: false,
    featureBranchName: 'feature',
    worktreePath: '/fake',
    prUrl: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    revision: 0,
    baseSha: 'base',
  };
  memory.changeRequests.set(crId, cr);
  const repo: Repository = {
    id: 'repo',
    projectId: 'project',
    name: 'Fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const state = {
    head: 'ours',
    target: 'new-base',
    shared: true,
    conflicted: false,
    integrated: new Set(['base']),
  };
  const git = {
    ensureBareClone: vi.fn(() => Promise.resolve()),
    headSha: vi.fn(() => Promise.resolve<string | null>(state.target)),
    worktreeHead: vi.fn(() => Promise.resolve(state.head)),
    resolveWorktreePath: vi.fn(() => Promise.resolve('/fake')),
    mergeBase: vi.fn((_repoId: string, _a: string, _b: string) =>
      Promise.resolve<string | null>(cr.baseSha ?? 'base'),
    ),
    changedFiles: vi.fn(() =>
      Promise.resolve([{ path: 'src/payment.ts', op: 'M' as const, additions: 1, deletions: 1 }]),
    ),
    diffTrees: vi.fn(() =>
      Promise.resolve([
        { path: state.shared ? 'src/payment.ts' : 'src/invoice.ts', status: 'modified' as const },
      ]),
    ),
    logRange: vi.fn(() =>
      Promise.resolve(
        state.integrated.has(state.target)
          ? { count: 0, commits: [] }
          : { count: 1, commits: [{ sha: state.target, subject: 'A landed change' }] },
      ),
    ),
    mergeConflicts: vi.fn(
      (): Promise<MergeConflicts> =>
        Promise.resolve<MergeConflicts>(
          state.conflicted
            ? {
                clean: false,
                files: [
                  {
                    path: 'src/payment.ts',
                    kind: 'content',
                    oursPath: null,
                    theirsPath: null,
                    base: 'old\n',
                    ours: 'ours\n',
                    theirs: 'theirs\n',
                    marked: `<<<<<<< ${state.head}\nours\n||||||| base\nold\n=======\ntheirs\n>>>>>>> ${state.target}\n`,
                  },
                ],
              }
            : { clean: true },
        ),
    ),
    mergeIntoWorktree: vi.fn((_repoId: string, _crId: string, ref: string) => {
      state.integrated.add(ref);
      state.head = `merged-${ref}`;
      return Promise.resolve<WorktreeMerge>({ merged: true, sha: state.head });
    }),
    fastForwardWorktree: vi.fn((_repoId: string, _crId: string, ref: string) => {
      state.integrated.add(ref);
      state.head = ref;
      return Promise.resolve(ref);
    }),
    pushBranch: vi.fn(() => Promise.resolve()),
  };
  const conflicts = new TestBaseConflicts(memory);
  const store = new FakeCrStore(memory);
  const recordBaseSha = vi.fn((_id: string, sha: string) => {
    cr.baseSha = sha;
    return Promise.resolve();
  });
  const deps: EarlyUpdateDeps = {
    git,
    changeRequests: { findById: () => Promise.resolve(cr), recordBaseSha },
    repositories: { findById: () => Promise.resolve(repo) },
    baseConflicts: conflicts,
    frozenSettings: { read: () => Promise.resolve(null) },
    crChanges: { bump: () => Promise.resolve(1) },
    crStore: store,
  };
  return { deps, git, state, cr, conflicts, store, memory, recordBaseSha };
}
