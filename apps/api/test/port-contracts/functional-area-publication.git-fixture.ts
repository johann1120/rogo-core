import { randomUUID } from 'node:crypto';
import { FakeCodeMapRevisionStore } from '../../src/governance/core/code-map-driven-governance/__fakes__/FakeCodeMapRevisionStore.js';
import { definitionsOf } from '../../src/governance/core/code-map-driven-governance/hierarchy.js';
import { PublishedCodeMapRefreshEvents } from '../../src/governance/core/code-map-driven-governance/PublishedCodeMapRefreshEvents.js';
import { GitFunctionalAreaPublication } from '../../src/governance/infrastructure/git/GitFunctionalAreaPublication.js';
import { InMemoryFunctionalAreaStore } from '../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import type { IRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeGitService } from '../../src/shared/core/ports/__fakes__/FakeGitService.js';
import {
  createInMemoryStore,
  type InMemoryStore,
  worktreeKey,
} from '../../src/shared/core/ports/__fakes__/store.js';
import type { PushOptions } from '../../src/shared/core/ports/GitService.port.js';

// A source-commit push model. The broad FakeGitService tracks pushes but does not copy a source
// sha's tree to a target branch; this fixture adds that transport behavior without starting git.
class PublishingGit extends FakeGitService {
  collision: (() => void) | undefined;
  checkoutCollision: (() => void) | undefined;
  failAll = false;
  constructor(readonly memory: InMemoryStore) {
    super(memory);
  }
  override async createWorktree(repoId: string, crId: string, branch: string, baseBranch: string) {
    if (this.checkoutCollision !== undefined) {
      const collide = this.checkoutCollision;
      this.checkoutCollision = undefined;
      collide();
    }
    const info = await super.createWorktree(repoId, crId, branch, baseBranch);
    const wt = this.memory.worktrees.get(worktreeKey(repoId, crId));
    if (wt === undefined) throw new Error('Worktree missing');
    for (const [path, content] of this.memory.branchFiles.get(`${repoId}:${baseBranch}`) ?? []) {
      wt.files.set(path, content);
      wt.committedContent.set(path, content);
      wt.committedPaths.add(path);
    }
    return info;
  }
  override async pushBranch(
    repoId: string,
    repoUrl: string,
    branch: string,
    options: PushOptions = {},
  ) {
    if (this.collision !== undefined) {
      const collide = this.collision;
      this.collision = undefined;
      collide();
      this.pushFailures.push(new Error('non-fast-forward'));
    }
    if (this.failAll) this.pushFailures.push(new Error('Remote unavailable'));
    await super.pushBranch(repoId, repoUrl, branch, options);
    const tree = options.sha === undefined ? undefined : this.memory.shaTrees.get(options.sha);
    if (tree === undefined) throw new Error('Source commit missing');
    this.memory.branchFiles.set(`${repoId}:${branch}`, new Map(tree));
    this.landOnOrigin(repoId, branch, 'Publish map', Object.fromEntries(tree));
  }
}
export function gitPublicationFixture() {
  const repositoryId = randomUUID(),
    memory = createInMemoryStore(),
    git = new PublishingGit(memory);
  const repo: Repository = {
    id: repositoryId,
    projectId: randomUUID(),
    name: 'Repository',
    repoUrl: 'file:///fixture',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    description: null,
    assuranceLevelPin: null,
    allowDirectMerge: true,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  git.landOnOrigin(repositoryId, 'main', 'Initial');
  memory.branchFiles.set(`${repositoryId}:main`, new Map());
  const repositories: IRepositoryService = {
    findById: (id: string) => Promise.resolve(id === repositoryId ? repo : null),
    findByGithubFullName: () => Promise.resolve(repo),
    list: () => Promise.resolve({ data: [repo], nextCursor: null }),
    create: () => Promise.reject(new Error('Read-only repository fixture')),
    update: () => Promise.reject(new Error('Read-only repository fixture')),
    delete: () => Promise.reject(new Error('Read-only repository fixture')),
  };
  const events = new PublishedCodeMapRefreshEvents();
  const revisions = new FakeCodeMapRevisionStore();
  const maps = new InMemoryFunctionalAreaStore(
      git,
      repositories,
      () => new Date(),
      revisions,
      events,
    ),
    publisher = new GitFunctionalAreaPublication({ git, repositories, maps });
  return {
    repositoryId,
    repositories,
    events,
    revisions,
    memory,
    git,
    maps,
    publisher,
    read: async () => {
      const map = await maps.refresh(repositoryId);
      return map === null
        ? []
        : definitionsOf(map.index).map(({ id, name, purpose, parent }) => ({
            id,
            name,
            purpose,
            parent,
          }));
    },
    failNext: () => {
      git.failAll = true;
    },
  };
}
