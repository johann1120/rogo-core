// ReadOnlyWorktrees over REAL git in temp dirs (_plans/chats-read-code.md, 1.3): an origin per
// repository, fetched through SimpleGitService into its bare clones under a temp SOURCE_ROOT,
// checked out under another base folder than intake's. What intake's spec does not show: the
// owner lock, what a removal keeps, no bare-wide prune, and the branch pin.
/* eslint-disable security/detect-non-literal-fs-filename */

import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { conversationOwnerReason } from '../../src/change-requests/core/domain/worktree-layout.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { ReadOnlyWorktrees } from '../../src/shared/infrastructure/git/ReadOnlyWorktrees.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { SAFE_BARE } from '../../src/shared/infrastructure/git/safe-bare.js';

// Real git throughout; a test can make `git worktree list` fail (run-logging 10.1), which no
// real repository state does without also breaking the checkout's own `rev-parse`.
const faults = vi.hoisted(() => ({ worktreeList: false }));
vi.mock('simple-git', async (importOriginal) => {
  const real = await importOriginal<typeof import('simple-git')>();
  const wrapped = ((...args: Parameters<typeof real.simpleGit>) => {
    const git = real.simpleGit(...args);
    const raw = git.raw.bind(git) as (commands: string[]) => Promise<string>;
    return Object.assign(git, {
      raw: (commands: string[]) =>
        faults.worktreeList && commands[0] === 'worktree' && commands[1] === 'list'
          ? Promise.reject(new Error('fatal: unable to read worktree list: Input/output error'))
          : raw(commands),
    });
  }) as typeof real.simpleGit;
  return { ...real, simpleGit: wrapped, default: wrapped };
});

const STACK = 'test';
const owner = (id: string): string => conversationOwnerReason(STACK, id);
const repoRoot = (id: string): string => path.posix.join('repos', id);

interface World {
  engine: ReadOnlyWorktrees;
  base: string;
  scratchDir: string;
  warnings: { fields: unknown; message: string }[];
  // A repository whose `main` has one commit; its id.
  addRepository(name: string): Promise<string>;
  // A commit adding `file` lands on origin's `branch` (made from `main` when new); its sha.
  land(repositoryId: string, file: string, branch?: string): Promise<string>;
  // A commit on `branch` pushed into the bare clone's own `refs/heads/`, origin never told; its sha.
  landInBare(repositoryId: string, file: string, branch: string): Promise<string>;
  bare(repositoryId: string): string;
  setDefaultBranch(repositoryId: string, branch: string): void;
  teardown(): Promise<void>;
}

function repository(id: string, name: string, repoUrl: string): Repository {
  return {
    id,
    projectId: '33333333-3333-4333-8333-333333333333',
    name,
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

async function makeWorld(): Promise<World> {
  const scratch: string[] = [];
  const temp = async (what: string): Promise<string> => {
    const dir = await mkdtemp(path.join(tmpdir(), `rogo-worktrees-${what}-`));
    scratch.push(dir);
    return dir;
  };
  const sourceRoot = await temp('source');
  const dataDir = await temp('data');
  const scratchDir = await temp('scratch');
  const base = path.join(dataDir, 'worktrees', 'conversations');
  const repos = new Map<string, Repository>();
  const seeds = new Map<string, string>();
  const warnings: { fields: unknown; message: string }[] = [];
  const git = new SimpleGitService(
    sourceRoot,
    new FakeGitAuthProvider(),
    (id) => Promise.resolve(repoRoot(id)),
    () => Promise.resolve('unused'),
  );
  const engine = new ReadOnlyWorktrees({
    baseDir: base,
    owner,
    sourceRoot,
    resolveRepoRoot: (id) => Promise.resolve(repoRoot(id)),
    git,
    repositories: { findById: (id) => Promise.resolve(repos.get(id) ?? null) },
    logger: {
      warn: ((fields: unknown, message: string) => {
        warnings.push({ fields, message });
      }) as never,
    },
  });
  const bare = (repositoryId: string): string =>
    path.join(sourceRoot, `${repoRoot(repositoryId)}.git`);

  const commitOn = async (seed: string, file: string, branch: string): Promise<string> => {
    const g = simpleGit(seed);
    const branches = await g.branchLocal();
    if (branches.current !== branch) {
      await (branches.all.includes(branch)
        ? g.checkout(branch)
        : g.checkout(['-b', branch, 'main']));
    }
    await writeFile(path.join(seed, file), `${file}\n`);
    await g.add('.');
    await g.commit(`add ${file}`);
    const sha = (await g.raw(['rev-parse', 'HEAD'])).trim();
    await g.checkout('main');
    return sha;
  };

  return {
    engine,
    base,
    scratchDir,
    warnings,
    async addRepository(name) {
      const id = randomUUID();
      const seed = await temp('seed');
      const origin = path.join(await temp('origin'), 'origin.git');
      const g = simpleGit(seed);
      await g.init(['-b', 'main']);
      await g.addConfig('user.email', 'seed@example.com');
      await g.addConfig('user.name', 'Seed');
      await writeFile(path.join(seed, 'README.md'), `# ${name}\n`);
      await mkdir(path.join(seed, 'src'));
      await writeFile(path.join(seed, 'src', 'index.ts'), 'export {};\n');
      await g.add('.');
      await g.commit('init');
      await simpleGit().clone(seed, origin, ['--bare']);
      seeds.set(id, seed);
      repos.set(id, repository(id, name, origin));
      return id;
    },
    async land(repositoryId, file, branch = 'main') {
      const seed = seeds.get(repositoryId) ?? '';
      const sha = await commitOn(seed, file, branch);
      await simpleGit(seed).push(repos.get(repositoryId)?.repoUrl ?? '', branch);
      return sha;
    },
    async landInBare(repositoryId, file, branch) {
      const seed = seeds.get(repositoryId) ?? '';
      const sha = await commitOn(seed, file, branch);
      await simpleGit(seed).push(bare(repositoryId), `${branch}:refs/heads/${branch}`);
      return sha;
    },
    bare,
    setDefaultBranch(repositoryId, branch) {
      const repo = repos.get(repositoryId);
      if (repo !== undefined) repos.set(repositoryId, { ...repo, defaultBranch: branch });
    },
    async teardown() {
      for (const dir of scratch) await unlockTree(dir);
      await Promise.all(scratch.map((dir) => rm(dir, { recursive: true, force: true })));
    },
  };
}

async function unlockTree(entry: string): Promise<void> {
  const st = await lstat(entry).catch(() => null);
  if (st === null || st.isSymbolicLink()) return;
  await chmod(entry, (st.mode & 0o7777) | 0o200);
  if (!st.isDirectory()) return;
  for (const child of await readdir(entry)) await unlockTree(path.join(entry, child));
}

async function entries(dir: string): Promise<string[]> {
  const names = await readdir(dir).catch(() => []);
  return names.toSorted((a, b) => a.localeCompare(b));
}

async function headOf(dir: string): Promise<string | null> {
  const marker = await lstat(path.join(dir, '.git')).catch(() => null);
  if (marker === null) return null;
  return (await simpleGit(dir, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();
}

// Each worktree the bare lists, its path's last segment and its lock line.
async function listed(bare: string): Promise<{ name: string; locked: string | null }[]> {
  const out = await simpleGit(bare, SAFE_BARE).raw(['worktree', 'list', '--porcelain']);
  return out
    .split(/\n\n+/)
    .filter((block) => block.startsWith('worktree '))
    .map((block) => {
      const lines = block.split('\n');
      const locked = lines.find((line) => line === 'locked' || line.startsWith('locked '));
      return {
        name: path.basename((lines[0] ?? '').slice('worktree '.length)),
        locked: locked === undefined ? null : locked.slice('locked'.length).trim(),
      };
    });
}

describe('ReadOnlyWorktrees (real git, temp dirs)', () => {
  let world: World;

  beforeEach(async () => {
    world = await makeWorld();
  });
  afterEach(async () => {
    await world.teardown();
  });

  async function prepareOne(
    name = 'api',
  ): Promise<{ repositoryId: string; id: string; sha: string; root: string; dir: string }> {
    const repositoryId = await world.addRepository(name);
    const pin = await world.engine.pinBranch(repositoryId);
    const id = randomUUID();
    const prepared = await world.engine.prepare(id, [{ repositoryId, sha: pin.sha }]);
    return {
      repositoryId,
      id,
      sha: pin.sha,
      root: prepared.root,
      dir: prepared.dirs[0]?.path ?? '',
    };
  }

  describe('checkouts', () => {
    it('checks out under its own base folder, one root per id, nothing writable', async () => {
      const { id, sha, root, dir } = await prepareOne();

      expect(root).toBe(path.join(world.base, id));
      expect(dir).toBe(path.join(root, 'api'));
      expect(await headOf(dir)).toBe(sha);
      expect(await world.engine.ids()).toEqual([id]);
      // Intake's folder is not this engine's.
      expect(await entries(path.dirname(world.base))).toEqual(['conversations']);
      await expect(writeFile(path.join(root, 'x'), 'x')).rejects.toThrow();
      await expect(writeFile(path.join(dir, 'README.md'), 'x')).rejects.toThrow();
    });

    it('keeps what `keep` names and runs `inside` while the root is writable', async () => {
      const repositoryId = await world.addRepository('api');
      const { sha } = await world.engine.pinBranch(repositoryId);
      const id = randomUUID();
      const first = await world.engine.prepare(id, [{ repositoryId, sha }], {
        inside: async (root) => {
          await writeFile(path.join(root, 'notes.md'), 'mine\n');
          return 'wrote';
        },
      });
      expect(first.inside).toBe('wrote');
      expect(await entries(first.root)).toEqual(['api', 'notes.md']);

      await world.engine.prepare(id, [{ repositoryId, sha }], { keep: ['notes.md'] });
      expect(await entries(first.root)).toEqual(['api', 'notes.md']);

      const again = await world.engine.prepare(id, [{ repositoryId, sha }]);
      expect(again.inside).toBeUndefined();
      expect(await entries(first.root)).toEqual(['api']);

      await expect(
        world.engine.prepare(id, [{ repositoryId, sha }], { keep: ['api'] }),
      ).rejects.toThrow(/kept/);
    });

    it('keeps distinct revisions of one repository under separate checkout keys and reuses each pin', async () => {
      const repositoryId = await world.addRepository('api');
      const base = await world.engine.pinBranch(repositoryId);
      const featureSha = await world.land(repositoryId, 'feature.ts', 'rogo/cr-18');
      const id = randomUUID();
      const pins = [
        { repositoryId, sha: base.sha },
        { repositoryId, checkoutKey: 'feature', sha: featureSha },
      ];
      const prepared = await world.engine.prepare(id, pins);
      expect(prepared.dirs.map(({ checkoutKey, name }) => ({ checkoutKey, name }))).toEqual([
        { checkoutKey: undefined, name: 'api' },
        { checkoutKey: 'feature', name: 'api-feature' },
      ]);
      const ordinary = prepared.dirs[0];
      const feature = prepared.dirs[1];
      if (ordinary === undefined || feature === undefined) throw new Error('missing checkout');
      expect(await headOf(ordinary.path)).toBe(base.sha);
      expect(await headOf(feature.path)).toBe(featureSha);
      const before = await lstat(path.join(feature.path, 'feature.ts'));
      await world.engine.prepare(id, pins);
      expect((await lstat(path.join(feature.path, 'feature.ts'))).ino).toBe(before.ino);
      await expect(
        world.engine.prepare(id, [
          { repositoryId, sha: base.sha },
          { repositoryId, sha: base.sha },
        ]),
      ).rejects.toThrow(/pinned twice/);
      await expect(
        world.engine.prepare(id, [{ repositoryId, sha: base.sha, checkoutKey: '../escape' }]),
      ).rejects.toThrow(/checkout key/);
    });

    it('leaves a folder already at its pin in place', async () => {
      const { repositoryId, id, sha, dir } = await prepareOne();
      const marker = (await lstat(path.join(dir, 'README.md'))).ino;

      await world.engine.prepare(id, [{ repositoryId, sha }]);

      expect((await lstat(path.join(dir, 'README.md'))).ino).toBe(marker);
    });

    it('refuses an id that is not a plain name, before anything is enqueued', async () => {
      const repositoryId = await world.addRepository('api');
      const { sha } = await world.engine.pinBranch(repositoryId);
      await expect(world.engine.prepare('../x', [{ repositoryId, sha }])).rejects.toThrow();
      await expect(world.engine.release('a/b')).rejects.toThrow();
    });
  });

  describe('owner locks', () => {
    it("locks each checkout with the owner's reason, and release removes it after reading it", async () => {
      const { repositoryId, id, root } = await prepareOne();

      expect(await listed(world.bare(repositoryId))).toEqual([
        { name: path.basename(world.bare(repositoryId)), locked: null },
        { name: 'api', locked: owner(id) },
      ]);

      await world.engine.release(id);

      expect(await listed(world.bare(repositoryId))).toHaveLength(1);
      expect(await entries(world.base)).not.toContain(path.basename(root));
      expect(world.warnings).toEqual([]);
    });

    it('keeps a checkout locked with another reason, and the root around it', async () => {
      const { repositoryId, id, sha, root, dir } = await prepareOne();
      const bare = simpleGit(world.bare(repositoryId), SAFE_BARE);
      const other = conversationOwnerReason(STACK, randomUUID());
      await bare.raw(['worktree', 'unlock', dir]);
      await bare.raw(['worktree', 'lock', '--reason', other, dir]);

      await world.engine.release(id);

      expect(await headOf(dir)).toBe(sha);
      expect(await entries(root)).toEqual(['api']);
      expect((await listed(world.bare(repositoryId)))[1]).toEqual({ name: 'api', locked: other });
      expect(world.warnings.map((w) => w.message)).toEqual(['git.worktree.foreign_lock_kept']);
    });

    // run-logging 10.1, old → new: a failed `git worktree list` used to read as "not
    // registered", so the foreign-lock guard was skipped and the checkout rm -rf'd. Now what the
    // bare lists is unknown, the removal is refused and logged, and the folder stays.
    it('keeps a checkout whose bare cannot list its worktrees, and says so', async () => {
      const { repositoryId, id, sha, root, dir } = await prepareOne();
      faults.worktreeList = true;
      try {
        await world.engine.release(id);
      } finally {
        faults.worktreeList = false;
      }

      expect(await headOf(dir)).toBe(sha);
      expect(await entries(root)).toEqual(['api']);
      expect((await listed(world.bare(repositoryId)))[1]).toEqual({
        name: 'api',
        locked: owner(id),
      });
      expect(world.warnings).toEqual([
        {
          message: 'git.worktree.removal_refused',
          fields: expect.objectContaining({
            path: dir,
            owner: owner(id),
            err: expect.objectContaining({
              message: expect.stringContaining('Input/output error'),
            }),
          }),
        },
      ]);

      // Once git can answer again, the same release removes it.
      await world.engine.release(id);
      expect(await entries(world.base)).toEqual([]);
    });

    it('removes an unlocked checkout made before the locks, as before', async () => {
      const { repositoryId, id, dir } = await prepareOne();
      await simpleGit(world.bare(repositoryId), SAFE_BARE).raw(['worktree', 'unlock', dir]);

      await world.engine.release(id);

      expect(await listed(world.bare(repositoryId))).toHaveLength(1);
      expect(await entries(world.base)).toEqual([]);
    });

    it('makes a checkout again whose folder went while its lock of ours stayed registered', async () => {
      const { repositoryId, id, sha, root, dir } = await prepareOne();
      await unlockTree(root);
      await rm(dir, { recursive: true, force: true });

      const again = await world.engine.prepare(id, [{ repositoryId, sha }]);

      expect(await headOf(again.dirs[0]?.path ?? '')).toBe(sha);
      expect(await listed(world.bare(repositoryId))).toEqual([
        { name: path.basename(world.bare(repositoryId)), locked: null },
        { name: 'api', locked: owner(id) },
      ]);
    });

    it("never prunes another worktree's registration of the bare", async () => {
      const { repositoryId, id } = await prepareOne();
      const bare = simpleGit(world.bare(repositoryId), SAFE_BARE);
      // Someone else's checkout, unlocked, its folder gone: `git worktree prune` would drop it.
      const elsewhere = path.join(world.scratchDir, 'elsewhere');
      await bare.raw(['worktree', 'add', '--detach', elsewhere, 'HEAD']);
      await rm(elsewhere, { recursive: true, force: true });
      // Another stack's, locked, its folder gone.
      const theirs = path.join(world.scratchDir, 'theirs');
      const theirReason = conversationOwnerReason('develop', id);
      await bare.raw([
        'worktree',
        'add',
        '--lock',
        '--reason',
        theirReason,
        '--detach',
        theirs,
        'HEAD',
      ]);
      await rm(theirs, { recursive: true, force: true });

      await world.engine.release(id);

      const names = (await listed(world.bare(repositoryId))).map((w) => w.name);
      expect(names).toContain('elsewhere');
      expect(names).toContain('theirs');
      expect(names).not.toContain('api');
    });
  });

  describe('pinBranch', () => {
    it("reads Rogo's own branch from the bare's refs/heads first", async () => {
      const repositoryId = await world.addRepository('api');
      await world.engine.pinBranch(repositoryId);
      const onOrigin = await world.land(repositoryId, 'ORIGIN.md', 'cr-1');
      const inBare = await world.landInBare(repositoryId, 'BARE.md', 'cr-1');
      expect(inBare).not.toBe(onOrigin);

      expect(await world.engine.pinBranch(repositoryId, 'cr-1', 'main')).toEqual({
        sha: inBare,
        branch: 'cr-1',
        fellBack: false,
      });
    });

    it("reads a branch only origin has from origin's mirror", async () => {
      const repositoryId = await world.addRepository('api');
      const sha = await world.land(repositoryId, 'FEATURE.md', 'feature');

      expect(await world.engine.pinBranch(repositoryId, 'feature')).toEqual({
        sha,
        branch: 'feature',
        fellBack: false,
      });
    });

    it('falls back to the fallback on origin when the branch is nowhere', async () => {
      const repositoryId = await world.addRepository('api');
      const sha = await world.land(repositoryId, 'RELEASE.md', 'release');

      expect(await world.engine.pinBranch(repositoryId, 'cr-9-gone', 'release')).toEqual({
        sha,
        branch: 'release',
        fellBack: true,
      });
    });

    it('falls back to the default branch on origin, and reads it with no branch asked', async () => {
      const repositoryId = await world.addRepository('api');
      const sha = await world.land(repositoryId, 'MAIN.md');

      expect(await world.engine.pinBranch(repositoryId, 'cr-9-gone', 'gone-too')).toEqual({
        sha,
        branch: 'main',
        fellBack: true,
      });
      expect(await world.engine.pinBranch(repositoryId)).toEqual({
        sha,
        branch: 'main',
        fellBack: false,
      });
    });

    it("pins origin's main, not the bare's stale refs/heads/main, for a fallback and the default", async () => {
      const repositoryId = await world.addRepository('api');
      const first = await world.engine.pinBranch(repositoryId);
      const moved = await world.land(repositoryId, 'LATER.md');
      const stale = (
        await simpleGit(world.bare(repositoryId), SAFE_BARE).raw(['rev-parse', 'refs/heads/main'])
      ).trim();

      const viaFallback = await world.engine.pinBranch(repositoryId, 'cr-9-gone', 'main');
      const viaDefault = await world.engine.pinBranch(repositoryId);

      expect(stale).toBe(first.sha);
      expect(viaFallback).toEqual({ sha: moved, branch: 'main', fellBack: true });
      expect(viaDefault).toEqual({ sha: moved, branch: 'main', fellBack: false });
    });

    it('refuses a name that is not a branch name, and throws when nothing resolves', async () => {
      const repositoryId = await world.addRepository('api');
      for (const name of ['--all', '../x', 'a..b', 'x.lock']) {
        await expect(world.engine.pinBranch(repositoryId, name)).rejects.toThrow(/branch name/);
      }
      await expect(world.engine.pinBranch(randomUUID())).rejects.toThrow(/no repository/);
      world.setDefaultBranch(repositoryId, 'trunk');
      await expect(world.engine.pinBranch(repositoryId, 'cr-9-gone', 'gone-too')).rejects.toThrow(
        /none of cr-9-gone, gone-too, trunk resolves/,
      );
    });
  });

  describe('the per-id chain', () => {
    it('orders a release called while prepare runs after it: no folder is left', async () => {
      const repositoryId = await world.addRepository('api');
      const { sha } = await world.engine.pinBranch(repositoryId);
      const id = randomUUID();

      const preparing = world.engine.prepare(id, [{ repositoryId, sha }]);
      const releasing = world.engine.release(id);
      await Promise.all([preparing, releasing]);

      expect(await entries(world.base)).toEqual([]);
      expect(await listed(world.bare(repositoryId))).toHaveLength(1);
    });
  });
});
