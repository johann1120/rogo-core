import { describe, expect, it, vi } from 'vitest';
import { FakeCodeMapRevisionStore } from '../../../src/governance/core/code-map-driven-governance/__fakes__/FakeCodeMapRevisionStore.js';
import { StaleCodeMapRevisionError } from '../../../src/governance/core/code-map-driven-governance/CodeMapRevisionStore.port.js';
import { currentAreaMap } from '../../../src/governance/core/code-map-driven-governance/current-map.js';
import {
  areaTreeOf,
  areaTreeVersionOf,
} from '../../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { InMemoryFunctionalAreaStore } from '../../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import type { Repository } from '../../../src/shared/core/domain/types.js';
import { FakeGitService } from '../../../src/shared/core/ports/__fakes__/FakeGitService.js';
import { FakeRepositoryService } from '../../../src/shared/core/ports/__fakes__/FakeRepositoryService.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

function fixture() {
  const memory = createInMemoryStore();
  const repo: Repository = {
    id: 'repo',
    projectId: 'project',
    name: 'repository',
    description: null,
    repoUrl: 'https://example.com/repository.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    assuranceLevelPin: null,
    allowDirectMerge: true,
    isActive: true,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  memory.repositories.set(repo.id, repo);
  const files = new Map([
    ['_rogo/policy.yaml', 'functionalArea: app\nname: App\npurpose: Application.\n'],
  ]);
  memory.branchFiles.set('repo:main', files);
  const git = new FakeGitService(memory);
  git.refs.set('origin/main', 'head-1');
  const revisions = new FakeCodeMapRevisionStore();
  const store = new InMemoryFunctionalAreaStore(
    git,
    new FakeRepositoryService(memory),
    () => new Date(0),
    revisions,
  );
  return { store, revisions, git, files, memory };
}

describe('compiled code-map publication', () => {
  it('keeps the existing in-memory behavior when no revision store is configured', async () => {
    const { git, memory, revisions } = fixture();
    const store = new InMemoryFunctionalAreaStore(git, new FakeRepositoryService(memory));
    const first = await store.get('repo');
    expect(first?.index.areas.map((area) => area.area)).toEqual(['app']);
    expect(await store.get('repo')).toBe(first);
    expect(await revisions.current('repo')).toBeNull();
  });

  it('publishes semantic identity and an unchanged refresh retains it', async () => {
    const { store, revisions } = fixture();
    const first = await store.get('repo');
    if (first === null) throw new Error('fixture repository missing');
    const tree = areaTreeOf(first);
    const version = areaTreeVersionOf(tree);
    expect(areaTreeVersionOf({ ...tree, refreshedAt: 'later' })).toBe(version);
    expect(areaTreeVersionOf({ ...tree, hubs: ['new.ts'] })).not.toBe(version);
    expect((await revisions.current('repo'))?.version).toBe(version);
    const published = await revisions.current('repo');
    await store.refresh('repo');
    expect(await revisions.current('repo')).toEqual(published);
  });

  it('rejects a competing revision published during compilation and keeps the prior cache', async () => {
    const { store, revisions, git, files } = fixture();
    const first = await store.get('repo');
    git.refs.set('origin/main', 'head-2');
    files.set(
      'billing/_rogo/policy.yaml',
      'functionalArea: billing\nname: Billing\npurpose: Bills.\n',
    );
    const list = git.listFilesAtBranch.bind(git);
    vi.spyOn(git, 'listFilesAtBranch').mockImplementationOnce(async (...args) => {
      const current = await revisions.current('repo');
      await revisions.publish('repo', 'c'.repeat(64), current?.version ?? null);
      return list(...args);
    });
    await expect(store.refresh('repo')).rejects.toBeInstanceOf(StaleCodeMapRevisionError);
    expect(await store.get('repo')).toBe(first);
    expect((await revisions.current('repo'))?.version).toBe('c'.repeat(64));
    const retried = await store.refresh('repo');
    expect(retried?.headSha).toBe('head-2');
    expect(retried?.index.areas.map((area) => area.area)).toContain('billing');
  });

  it('refreshes a background reader after another process publishes a newer revision', async () => {
    const { store, revisions, git, files } = fixture();
    const first = await store.get('repo');
    const initial = await revisions.current('repo');
    await revisions.publish('repo', 'b'.repeat(64), initial?.version ?? null);
    git.refs.set('origin/main', 'head-2');
    files.set(
      'billing/_rogo/policy.yaml',
      'functionalArea: billing\nname: Billing\npurpose: Bills.\n',
    );
    expect(await store.get('repo')).toBe(first);
    const current = await currentAreaMap('repo', store, revisions);
    expect(current?.index.areas.map((area) => area.area)).toContain('billing');
    expect(current).not.toBe(first);
    expect(await currentAreaMap('repo', store, revisions)).toBe(current);
  });

  it('accepts a concurrent publication of the same compiled version', async () => {
    const { store, revisions } = fixture();
    const publish = revisions.publish.bind(revisions);
    vi.spyOn(revisions, 'publish').mockImplementationOnce(async (repo, version, expected) => {
      await publish(repo, version, null);
      return publish(repo, version, expected);
    });
    await expect(store.get('repo')).resolves.not.toBeNull();
  });

  it('removes the published identity and cached entry for a removed repository', async () => {
    const { store, revisions, memory } = fixture();
    await store.get('repo');
    memory.repositories.delete('repo');
    await expect(store.refresh('repo')).resolves.toBeNull();
    expect(await revisions.current('repo')).toBeNull();
    await expect(store.get('repo')).resolves.toBeNull();
  });
});
