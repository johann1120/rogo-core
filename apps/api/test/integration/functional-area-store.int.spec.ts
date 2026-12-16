// The functional area store against REAL git in temp dirs
// (_plans/initiatives-and-epics/detailed-design-stage1.md, chunk 1): a bare
// origin with a code map, cloned the way SimpleGitService clones, compiled off
// its default branch, and refreshed when the branch moves.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ancestorsOf,
  descendantsOf,
} from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { declaredAreas } from '../../src/governance/core/code-map-driven-governance/labels.js';
import { InMemoryFunctionalAreaStore } from '../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import type { IRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';

const MAPPED = '11111111-1111-4111-8111-111111111111';
const UNMAPPED = '22222222-2222-4222-8222-222222222222';

const CODE_MAP: Record<string, string> = {
  '_rogo/policy.yaml': 'functionalArea: app\nname: App\npurpose: Everything.\n',
  'billing/_rogo/policy.yaml':
    'functionalArea: billing\nname: Billing\npurpose: Money in.\nparent: app\n',
  'billing/invoices/_rogo/policy.yaml':
    'functionalArea: invoices\nname: Invoices\npurpose: Paper.\nparent: billing\n',
  'ui/_rogo/policy.yaml':
    'functionalArea: styling\nname: Styling\npurpose: Looks.\ncrossCutting: true\n',
  'billing/charge.ts': 'export {}\n',
};

function repository(id: string, repoUrl: string): Repository {
  return {
    id,
    projectId: '33333333-3333-4333-8333-333333333333',
    name: id === MAPPED ? 'mapped' : 'unmapped',
    description: null,
    repoUrl,
    defaultBranch: 'develop',
    clonePath: null,
    settings: {},
    assuranceLevelPin: null,
    allowDirectMerge: true,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('InMemoryFunctionalAreaStore (real git, temp dirs)', () => {
  let scratch: string[];
  let seeds: Map<string, string>;
  let repos: Map<string, Repository>;
  let git: SimpleGitService;
  let store: InMemoryFunctionalAreaStore;

  async function originWith(id: string, files: Record<string, string>): Promise<void> {
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-areas-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-areas-origin-'));
    const bare = path.join(originDir, 'origin.git');
    scratch.push(seed, originDir);
    const g = simpleGit(seed);
    await g.init(['-b', 'develop']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(seed, 'README.md'), 'fixture\n');
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
      await writeFile(path.join(seed, rel), content);
    }
    await g.add('.');
    await g.commit('init');
    await simpleGit().clone(seed, bare, ['--bare']);
    seeds.set(id, seed);
    repos.set(id, repository(id, bare));
  }

  async function pushToOrigin(id: string, rel: string, content: string): Promise<void> {
    const seed = seeds.get(id) ?? '';
    const g = simpleGit(seed);
    await mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
    await writeFile(path.join(seed, rel), content);
    await g.add('.');
    await g.commit(`change ${rel}`);
    await g.push(repos.get(id)?.repoUrl ?? '', 'develop');
  }

  beforeEach(async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-areas-source-'));
    scratch = [sourceRoot];
    seeds = new Map();
    repos = new Map();
    await originWith(MAPPED, CODE_MAP);
    await originWith(UNMAPPED, { 'src/index.ts': 'export {}\n' });
    git = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('unused'),
    );
    const repositories = {
      findById: (id: string) => Promise.resolve(repos.get(id) ?? null),
      list: () => Promise.resolve({ data: [...repos.values()], nextCursor: null }),
    } as unknown as IRepositoryService;
    store = new InMemoryFunctionalAreaStore(git, repositories);
  });

  afterEach(async () => {
    await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
  });

  it('compiles on the first read: one entry per area, with its depth and cross-cutting', async () => {
    const map = await store.get(MAPPED);
    expect(map?.index.warnings).toEqual([]);
    expect(map?.headSha).toMatch(/^[0-9a-f]{40}$/);
    const areas = declaredAreas(
      map?.index ?? {
        format: 'none',
        areas: [],
        definitions: [],
        hubs: [],
        warnings: [],
        errors: [],
        hierarchyErrors: [],
      },
    );
    // Shallowest folder first, as the code map compiles them.
    expect(areas.map((a) => [a.area, a.parent, a.depth, a.crossCutting])).toEqual([
      ['app', null, 0, false],
      ['billing', 'app', 1, false],
      ['styling', null, 0, true],
      ['invoices', 'billing', 2, false],
    ]);
  });

  it('keeps the tree: descendants and ancestors', async () => {
    const index = (await store.get(MAPPED))?.index ?? {
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    };
    expect(descendantsOf(index, 'app').toSorted((a, b) => a.localeCompare(b))).toEqual([
      'billing',
      'invoices',
    ]);
    expect(descendantsOf(index, 'invoices')).toEqual([]);
    expect(ancestorsOf(index, 'invoices')).toEqual(['billing', 'app']);
    expect(ancestorsOf(index, 'unknown')).toEqual([]);
  });

  it('gives a repository with no code map an index with no areas', async () => {
    const map = await store.get(UNMAPPED);
    expect(map?.index).toEqual({
      format: 'none',
      areas: [],
      definitions: [],
      hubs: [],
      warnings: [],
      errors: [],
      hierarchyErrors: [],
    });
  });

  it('answers null for a repository that is not registered', async () => {
    await expect(store.get('44444444-4444-4444-8444-444444444444')).resolves.toBeNull();
  });

  it('does not recompile an unchanged head, and swaps the index when it moves', async () => {
    const first = await store.get(MAPPED);
    const list = vi.spyOn(git, 'listFilesAtBranch');

    const unchanged = await store.refresh(MAPPED);
    expect(list).not.toHaveBeenCalled();
    expect(unchanged?.index).toBe(first?.index);
    expect(unchanged?.headSha).toBe(first?.headSha);

    await pushToOrigin(
      MAPPED,
      'payments/_rogo/policy.yaml',
      'functionalArea: payments\nname: Payments\npurpose: Money out.\n',
    );
    const moved = await store.refresh(MAPPED);
    expect(list).toHaveBeenCalledTimes(1);
    expect(moved?.headSha).not.toBe(first?.headSha);
    expect(moved?.index.areas.map((a) => a.area)).toContain('payments');
    // A read after the refresh serves the new map without touching git.
    await expect(store.get(MAPPED)).resolves.toBe(moved);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it('refreshes every registered repository', async () => {
    await store.get(MAPPED);
    await pushToOrigin(
      MAPPED,
      'payments/_rogo/policy.yaml',
      'functionalArea: payments\nname: Payments\npurpose: Money out.\n',
    );
    await store.refreshAll();
    const map = await store.get(MAPPED);
    expect(map?.index.areas.map((a) => a.area)).toContain('payments');
    await expect(store.get(UNMAPPED)).resolves.not.toBeNull();
  });

  it('turns an unreadable repository into an empty map that says why, and tries again', async () => {
    repos.set(MAPPED, repository(MAPPED, path.join(tmpdir(), 'no-such-origin.git')));
    const map = await store.refresh(MAPPED);
    expect(map?.index.areas).toEqual([]);
    expect(map?.index.warnings[0]).toMatch(/^code map unavailable: /);
    expect(map?.headSha).toBeNull();
  });
});
