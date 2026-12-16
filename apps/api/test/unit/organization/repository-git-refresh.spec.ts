// Changing a repository's target branch refreshes its code map at once (saveRepositoryGit →
// refreshAreasForTargetBranch), so the next read answers from the new branch instead of waiting
// for the periodic refresh (prod nexus-pipeline: an ssh repository gets no push webhook).

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getFunctionalAreaStore,
  registerFunctionalAreaStore,
  resetFunctionalAreaStore,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { InMemoryFunctionalAreaStore } from '../../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { saveRepositoryGit } from '../../../src/organization/features/repository-git/repository-git.routes.js';
import type { Repository } from '../../../src/shared/core/domain/types.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeRepositoryService } from '../../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const POLICY = (area: string) => `functionalArea: ${area}\nname: ${area}\npurpose: The ${area}.\n`;

function fixture() {
  const memory = createInMemoryStore();
  const repo: Repository = {
    id: 'repo',
    projectId: 'project',
    name: 'repository',
    description: null,
    repoUrl: 'git@github.com:owner/repository.git',
    defaultBranch: 'develop',
    clonePath: null,
    settings: {},
    assuranceLevelPin: null,
    allowDirectMerge: true,
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  memory.repositories.set(repo.id, repo);
  memory.branchFiles.set('repo:develop', new Map([['_rogo/policy.yaml', POLICY('old')]]));
  memory.branchFiles.set('repo:feature/new', new Map([['_rogo/policy.yaml', POLICY('fresh')]]));
  const git = new FakeGitService(memory);
  git.refs.set('origin/develop', 'develop-head');
  git.refs.set('origin/feature/new', 'feature-head');
  const repositories = new FakeRepositoryService(memory);
  registerRepositoryService(repositories);
  const store = new InMemoryFunctionalAreaStore(git, repositories, () => new Date(0));
  registerFunctionalAreaStore(store);
  return { store, git };
}

const body = (targetBranch: string) => ({
  targetBranch,
  authorName: null,
  authorEmail: null,
  crBranchPrefix: 'feature',
});

afterEach(() => {
  resetFunctionalAreaStore();
  resetRepositoryService();
  vi.restoreAllMocks();
});

describe('saveRepositoryGit refreshes the code map when the target branch moves', () => {
  it('the next read answers from the new branch, not the cached old one', async () => {
    const { store } = fixture();
    expect((await store.get('repo'))?.headSha).toBe('develop-head');

    const saved = await saveRepositoryGit('repo', body('feature/new'));

    expect(saved.targetBranch).toBe('feature/new');
    const map = await getFunctionalAreaStore().get('repo');
    expect(map?.headSha).toBe('feature-head');
    expect(map?.index.definitions.map((definition) => definition.id)).toEqual(['fresh']);
  });

  it('a branch git cannot read reads unreadable at once', async () => {
    const { store, git } = fixture();
    await store.get('repo');
    // What git says of a branch origin does not have (prod: nexus-pipeline before its push).
    vi.spyOn(git, 'headSha').mockRejectedValue(
      new Error('fatal: Not a valid object name origin/feature/not-pushed'),
    );

    await saveRepositoryGit('repo', body('feature/not-pushed'));

    const map = await store.get('repo');
    expect(map?.index.format).toBe('unreadable');
    expect(map?.headSha).toBeNull();
  });

  it('does not refresh when the target branch is unchanged', async () => {
    const { store } = fixture();
    const refresh = vi.spyOn(store, 'refresh');

    await saveRepositoryGit('repo', { ...body('develop'), crBranchPrefix: 'cr' });

    expect(refresh).not.toHaveBeenCalled();
  });

  it('keeps the saved change when the refresh fails', async () => {
    const { store } = fixture();
    vi.spyOn(store, 'refresh').mockRejectedValue(new Error('fetch failed'));

    const saved = await saveRepositoryGit('repo', body('feature/new'));

    expect(saved.targetBranch).toBe('feature/new');
  });
});
