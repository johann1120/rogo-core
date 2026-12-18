// GitBaseMoves over REAL git in temp dirs (_plans/initiatives-and-epics/detailed-design-stage4.md,
// 7b): an origin per repository, cloned and fetched through SimpleGitService
// into its bare clone under a temp SOURCE_ROOT, its code map compiled by the
// functional area store. The port's contract, then what only the adapter
// shows: a commit's files read once, a map that changed placing old commits
// anew, and a refresh that outlives its deadline.
/* eslint-disable security/detect-non-literal-fs-filename */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HostMerge } from '../../src/change-requests/core/pipeline/in-flight/facts.js';
import type { BaseMovesResult } from '../../src/change-requests/core/ports/BaseMoves.port.js';
import {
  type BareGit,
  GitBaseMoves,
} from '../../src/change-requests/infrastructure/git/GitBaseMoves.js';
import type {
  IFunctionalAreaStore,
  RepositoryAreaMap,
} from '../../src/governance/core/code-map-driven-governance/functional-area-store.js';
import { InMemoryFunctionalAreaStore } from '../../src/governance/infrastructure/git/InMemoryFunctionalAreaStore.js';
import type { IRepositoryService } from '../../src/organization/core/ports/RepositoryService.port.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { SAFE_BARE } from '../../src/shared/infrastructure/git/safe-bare.js';

import {
  CODE_MAP,
  describeBaseMovesContract,
  type LandingAuthor,
  type LandingEdit,
} from '../port-contracts/BaseMoves.contract.js';

interface World {
  moves: GitBaseMoves;
  store: InMemoryFunctionalAreaStore;
  // Every git call the adapter made, its arguments.
  calls: string[][];
  addRepository(at: Date): Promise<{ repositoryId: string; first: string }>;
  land(repositoryId: string, files: string[], at: Date, subject?: string): Promise<string>;
  landEdits(
    repositoryId: string,
    edits: LandingEdit[],
    at: Date,
    author: LandingAuthor,
  ): Promise<string>;
  // One file with this content lands; its sha.
  landFile(repositoryId: string, file: string, content: string, at: Date): Promise<string>;
  merge(
    repositoryId: string,
    branch: string[][],
    at: Date,
    changeRequestId: string | null,
  ): Promise<string>;
  // A branch merged as a person merges on the host: its own name and subject, the branch pushed
  // to origin too when `push`; no closer records it.
  mergeAs(
    repositoryId: string,
    input: { name: string; subject: string; push: boolean; files: string[]; at: Date },
  ): Promise<string>;
  // Every host merge the adapter asked to be named.
  hostAsked: HostMerge[];
  forcePush(repositoryId: string, to: string, files: string[], at: Date): Promise<string>;
  teardown(): Promise<void>;
}

const repoRoot = (id: string): string => path.posix.join('repos', id);

function repository(id: string, repoUrl: string): Repository {
  return {
    id,
    projectId: '33333333-3333-4333-8333-333333333333',
    name: `repo-${id.slice(0, 8)}`,
    description: null,
    repoUrl,
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    assuranceLevelPin: null,
    allowDirectMerge: true,
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

// `areas` wraps the store the adapter fetches through, for a spec that holds a fetch.
// `named` names a host merge as the facts would: by its pull request, else its branches.
async function makeWorld(
  areas: (store: InMemoryFunctionalAreaStore) => Pick<IFunctionalAreaStore, 'get' | 'refresh'> = (
    s,
  ) => s,
  named: (merge: HostMerge) => string | null = () => null,
): Promise<World> {
  const scratch: string[] = [];
  const temp = async (what: string): Promise<string> => {
    const dir = await mkdtemp(path.join(tmpdir(), `rogo-base-moves-${what}-`));
    scratch.push(dir);
    return dir;
  };
  const sourceRoot = await temp('source');
  const repos = new Map<string, Repository>();
  const seeds = new Map<string, string>();
  const merges = new Map<string, string>();
  const hostAsked: HostMerge[] = [];
  const calls: string[][] = [];
  let edits = 0;
  const git = new SimpleGitService(
    sourceRoot,
    new FakeGitAuthProvider(),
    (id) => Promise.resolve(repoRoot(id)),
    () => Promise.resolve('unused'),
  );
  const repositories = {
    findById: (id: string) => Promise.resolve(repos.get(id) ?? null),
    list: () => Promise.resolve({ data: [...repos.values()], nextCursor: null }),
  } as unknown as IRepositoryService;
  const store = new InMemoryFunctionalAreaStore(git, repositories);
  const counting: BareGit = (bare, args) => {
    calls.push(args);
    return simpleGit(bare, SAFE_BARE).raw(args);
  };
  const moves = new GitBaseMoves({
    sourceRoot,
    resolveRepoRoot: (id) => Promise.resolve(repoRoot(id)),
    repositories,
    areas: areas(store),
    merges: (_repositoryId, shas) =>
      Promise.resolve(
        new Map(shas.flatMap((sha) => (merges.has(sha) ? [[sha, merges.get(sha) ?? '']] : []))),
      ),
    hostMerges: (_repositoryId, asked) => {
      hostAsked.push(...asked);
      return Promise.resolve(
        new Map(
          asked.flatMap((merge) => {
            const id = named(merge);
            return id === null ? [] : [[merge.sha, id] as const];
          }),
        ),
      );
    },
    git: counting,
  });

  // A seed's git with its commits dated `at`, author and committer alike. Only
  // what git needs of the host's environment: simple-git refuses an editor or
  // a pager set there.
  const seedGit = (repositoryId: string, at: Date, author?: LandingAuthor) =>
    simpleGit(seeds.get(repositoryId) ?? '').env({
      PATH: process.env['PATH'] ?? '',
      HOME: process.env['HOME'] ?? '',
      GIT_AUTHOR_DATE: at.toISOString(),
      GIT_COMMITTER_DATE: at.toISOString(),
      ...(author !== undefined && {
        GIT_AUTHOR_NAME: author.name,
        GIT_AUTHOR_EMAIL: author.email,
      }),
    });
  const write = async (repositoryId: string, files: string[]): Promise<void> => {
    const seed = seeds.get(repositoryId) ?? '';
    for (const file of files) {
      edits += 1;
      await mkdir(path.dirname(path.join(seed, file)), { recursive: true });
      await writeFile(path.join(seed, file), `${file} ${String(edits)}\n`);
    }
  };
  const head = async (repositoryId: string): Promise<string> =>
    (await simpleGit(seeds.get(repositoryId) ?? '').raw(['rev-parse', 'HEAD'])).trim();
  const originOf = (repositoryId: string): string => repos.get(repositoryId)?.repoUrl ?? '';

  return {
    moves,
    store,
    calls,
    hostAsked,
    async addRepository(at) {
      const repositoryId = randomUUID();
      const seed = await temp('seed');
      const origin = path.join(await temp('origin'), 'origin.git');
      seeds.set(repositoryId, seed);
      const g = seedGit(repositoryId, at);
      await g.init(['-b', 'main']);
      await g.addConfig('user.email', 'seed@example.com');
      await g.addConfig('user.name', 'Seed');
      await writeFile(path.join(seed, 'README.md'), '# fixture\n');
      for (const [rel, content] of Object.entries(CODE_MAP)) {
        await mkdir(path.dirname(path.join(seed, rel)), { recursive: true });
        await writeFile(path.join(seed, rel), content);
      }
      await g.add('.');
      await g.commit('init');
      await simpleGit().clone(seed, origin, ['--bare']);
      repos.set(repositoryId, repository(repositoryId, origin));
      // Cloned as Rogo clones a repository it registers.
      await git.ensureBareClone(repositoryId, origin);
      return { repositoryId, first: await head(repositoryId) };
    },
    async land(repositoryId, files, at, subject) {
      await write(repositoryId, files);
      const g = seedGit(repositoryId, at);
      await g.add('.');
      await g.commit(subject ?? `change ${files.join(', ')}`);
      await g.push(originOf(repositoryId), 'main');
      return head(repositoryId);
    },
    async landEdits(repositoryId, landing, at, author) {
      const seed = seeds.get(repositoryId) ?? '';
      const g = seedGit(repositoryId, at, author);
      for (const edit of landing) {
        edits += 1;
        if ('rename' in edit) {
          await mkdir(path.dirname(path.join(seed, edit.to)), { recursive: true });
          await g.mv(edit.rename, edit.to);
          continue;
        }
        const file = 'binary' in edit ? edit.binary : edit.write;
        await mkdir(path.dirname(path.join(seed, file)), { recursive: true });
        const content =
          'binary' in edit
            ? Buffer.from([0, 1, 2, 0, 255, edits % 256, 0, 7])
            : Array.from(
                { length: edit.lines },
                (_, i) => `${file} ${String(edits)} ${String(i)}\n`,
              ).join('');
        await writeFile(path.join(seed, file), content);
      }
      await g.add('.');
      await g.commit('edit');
      await g.push(originOf(repositoryId), 'main');
      return head(repositoryId);
    },
    async landFile(repositoryId, file, content, at) {
      const seed = seeds.get(repositoryId) ?? '';
      await mkdir(path.dirname(path.join(seed, file)), { recursive: true });
      await writeFile(path.join(seed, file), content);
      const g = seedGit(repositoryId, at);
      await g.add('.');
      await g.commit(`write ${file}`);
      await g.push(originOf(repositoryId), 'main');
      return head(repositoryId);
    },
    async merge(repositoryId, branch, at, changeRequestId) {
      const name = `feature-${String(edits)}`;
      const g = seedGit(repositoryId, at);
      await g.checkoutLocalBranch(name);
      for (const files of branch) {
        await write(repositoryId, files);
        await g.add('.');
        await g.commit(`branch ${files.join(', ')}`);
      }
      await g.checkout('main');
      // Rogo lands a change request as one squashed commit; a person's merge keeps its parents.
      if (changeRequestId === null) {
        await g.raw(['merge', '--no-ff', name, '-m', `Merge ${name}`]);
      } else {
        await g.raw(['merge', '--squash', name]);
        await g.commit(`[CR] land ${name}`);
      }
      await g.push(originOf(repositoryId), 'main');
      const sha = await head(repositoryId);
      if (changeRequestId !== null) merges.set(sha, changeRequestId);
      return sha;
    },
    async mergeAs(repositoryId, input) {
      const g = seedGit(repositoryId, input.at);
      await g.checkoutLocalBranch(input.name);
      await write(repositoryId, input.files);
      await g.add('.');
      await g.commit(`branch ${input.files.join(', ')}`);
      if (input.push) await g.push(originOf(repositoryId), input.name);
      await g.checkout('main');
      await g.raw(['merge', '--no-ff', input.name, '-m', input.subject]);
      await g.push(originOf(repositoryId), 'main');
      return head(repositoryId);
    },
    async forcePush(repositoryId, to, files, at) {
      const g = seedGit(repositoryId, at);
      await g.raw(['reset', '--hard', to]);
      await write(repositoryId, files);
      await g.add('.');
      await g.commit('rewrite');
      await g.raw(['push', '--force', originOf(repositoryId), 'main']);
      return head(repositoryId);
    },
    async teardown() {
      await Promise.all(scratch.map((d) => rm(d, { recursive: true, force: true })));
    },
  };
}

describeBaseMovesContract('GitBaseMoves', async () => {
  const world = await makeWorld();
  return {
    port: world.moves,
    addRepository: (at) => world.addRepository(at),
    land: (repositoryId, files, at, subject) => world.land(repositoryId, files, at, subject),
    landEdits: (repositoryId, edits, at, author) =>
      world.landEdits(repositoryId, edits, at, author),
    merge: (repositoryId, branch, at, changeRequestId) =>
      world.merge(repositoryId, branch, at, changeRequestId),
    forcePush: (repositoryId, to, files, at) => world.forcePush(repositoryId, to, files, at),
    teardown: () => world.teardown(),
  };
});

const byText = (a: string, b: string): number => a.localeCompare(b);
const T0 = new Date('2026-09-01T09:00:00.000Z');
const hours = (n: number): Date => new Date(T0.getTime() + n * 3_600_000);

function commitsOf(result: BaseMovesResult) {
  if ('unknown' in result) throw new Error(`unknown: ${result.unknown}`);
  return result.commits;
}

// The commits whose files a `git log --no-walk` read, in order.
function filesRead(calls: string[][]): string[] {
  return calls
    .filter((args) => args.includes('--no-walk=unsorted'))
    .flatMap((args) => args.filter((arg) => /^[0-9a-f]{40}$/.test(arg)));
}

describe('GitBaseMoves (real git, temp dirs)', () => {
  let world: World;

  afterEach(async () => {
    await world.teardown();
  });

  describe('reading', () => {
    beforeEach(async () => {
      world = await makeWorld();
    });

    it('reads a commit’s files from git once, and the first-parent list again only when the head moves', async () => {
      const { repositoryId, first } = await world.addRepository(T0);
      const a = await world.land(repositoryId, ['src/payments/pay.ts'], hours(1));
      await world.moves.refresh(repositoryId, 10_000);

      await world.moves.since(repositoryId, { sha: first });
      await world.moves.since(repositoryId, { sha: first });
      expect(filesRead(world.calls)).toEqual([a]);
      const lists = (): number =>
        world.calls.filter((args) => args[0] === 'log' && args.includes('--first-parent')).length;
      expect(lists()).toBe(1);

      const b = await world.land(repositoryId, ['docs/b.md'], hours(2));
      await world.moves.refresh(repositoryId, 10_000);
      const commits = commitsOf(await world.moves.since(repositoryId, { sha: first }));
      expect(commits.map((c) => c.sha)).toEqual([a, b]);
      expect(filesRead(world.calls)).toEqual([a, b]);
      expect(lists()).toBe(2);
    });

    it('places what landed with today’s code map: a map that changed places an old commit anew', async () => {
      const { repositoryId, first } = await world.addRepository(T0);
      await world.land(repositoryId, ['src/billing/charge.ts'], hours(1));
      await world.moves.refresh(repositoryId, 10_000);
      expect(commitsOf(await world.moves.since(repositoryId, { sha: first }))[0]).toMatchObject({
        functionalAreas: [],
        unclaimed: 1,
      });

      // The map now claims `src/billing`: its policy file lands.
      await world.landFile(
        repositoryId,
        'src/billing/_rogo/policy.yaml',
        'functionalArea: billing\nname: Billing\npurpose: Money owed.\n',
        hours(2),
      );
      await world.moves.refresh(repositoryId, 10_000);
      const [charge] = commitsOf(await world.moves.since(repositoryId, { sha: first }));
      expect(charge).toMatchObject({
        functionalAreas: [{ functionalAreaId: 'billing', files: 1 }],
        unclaimed: 0,
      });
    });
  });

  describe('a merge made on the host (Phase 5, "Merge seen")', () => {
    beforeEach(async () => {
      world = await makeWorld(undefined, (merge) => {
        if (merge.pullRequest === 7) return 'cr-7';
        if (merge.branches.includes('feature/cr-9-refunds')) return 'cr-9';
        return null;
      });
    });

    it('names a squash by the pull request its subject ends with, and a merge by the branch its second parent heads', async () => {
      const { repositoryId, first } = await world.addRepository(T0);
      const squash = await world.land(
        repositoryId,
        ['src/payments/pay.ts'],
        hours(1),
        'Refund twice (#7)',
      );
      // Merged by a person with an edited subject: no pull request named, the branch on origin.
      const merged = await world.mergeAs(repositoryId, {
        name: 'feature/cr-9-refunds',
        subject: 'Land the refunds',
        push: true,
        files: ['src/payments/refund.ts'],
        at: hours(2),
      });
      // A pull request of no change request, and a merge of a branch origin never had.
      const github = await world.land(repositoryId, ['docs/a.md'], hours(3), 'Docs (#12)');
      const local = await world.mergeAs(repositoryId, {
        name: 'local-only',
        subject: 'Merge local-only',
        push: false,
        files: ['docs/b.md'],
        at: hours(4),
      });
      // One the closer recorded is never asked of the host.
      const rogo = await world.merge(repositoryId, [['docs/c.md']], hours(5), 'cr-closer');
      await world.moves.refresh(repositoryId, 10_000);

      const commits = commitsOf(await world.moves.since(repositoryId, { sha: first }));
      expect(commits.map((c) => [c.sha, c.changeRequestId])).toEqual([
        [squash, 'cr-7'],
        [merged, 'cr-9'],
        [github, null],
        [local, null],
        [rogo, 'cr-closer'],
      ]);
      expect(world.hostAsked.map((m) => m.sha).toSorted(byText)).toEqual(
        [squash, merged, github].toSorted(byText),
      );
      expect(world.hostAsked.find((m) => m.sha === merged)).toMatchObject({
        pullRequest: null,
        branches: ['feature/cr-9-refunds'],
      });
      expect(world.hostAsked.find((m) => m.sha === github)).toMatchObject({
        pullRequest: 12,
        branches: [],
      });
    });
  });

  describe('refresh', () => {
    // The fetch waits for `open` before it runs.
    let open: () => void;
    let held: Promise<void>;

    beforeEach(async () => {
      held = new Promise((resolve) => {
        open = resolve;
      });
      world = await makeWorld((store) => ({
        get: (id) => store.get(id),
        refresh: async (id): Promise<RepositoryAreaMap | null> => {
          await held;
          return store.refresh(id);
        },
      }));
    });

    it('returns past its deadline; until the fetch lands, the last one is what is read', async () => {
      const { repositoryId, first } = await world.addRepository(T0);
      const landed = await world.land(repositoryId, ['docs/a.md'], hours(1));

      const startedAt = Date.now();
      await world.moves.refresh(repositoryId, 50);
      expect(Date.now() - startedAt).toBeLessThan(5000);
      expect(commitsOf(await world.moves.since(repositoryId, { sha: first }))).toEqual([]);
      expect(world.moves.fetchedAt(repositoryId)).toBeNull();

      // A second refresh joins the fetch still running; it lands once let through.
      open();
      await world.moves.refresh(repositoryId, 10_000);
      expect(
        commitsOf(await world.moves.since(repositoryId, { sha: first })).map((c) => c.sha),
      ).toEqual([landed]);
      expect(world.moves.fetchedAt(repositoryId)).not.toBeNull();
    });
  });
});
