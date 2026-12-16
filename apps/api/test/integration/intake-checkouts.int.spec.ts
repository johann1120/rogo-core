// ReadOnlyCheckouts over REAL git in temp dirs (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4e): an origin per repository, fetched through SimpleGitService into
// its bare clones under a temp SOURCE_ROOT, checked out under a temp DATA_DIR.
// The port's contract, then what only the disk shows.
/* eslint-disable security/detect-non-literal-fs-filename */

import { randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ReadOnlyCheckouts } from '../../src/change-requests/infrastructure/git/cr-intake/ReadOnlyCheckouts.js';
import type { Repository } from '../../src/shared/core/domain/types.js';
import { FakeGitAuthProvider } from '../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { processGitExecution } from '../../src/shared/infrastructure/git/GitExecution.js';
import { SimpleGitService } from '../../src/shared/infrastructure/git/SimpleGitService.js';
import { SAFE_BARE } from '../../src/shared/infrastructure/git/safe-bare.js';

import { describeIntakeCheckoutsContract } from '../port-contracts/IntakeCheckouts.contract.js';

interface World {
  checkouts: ReadOnlyCheckouts;
  sourceRoot: string;
  // A repository whose `main` has one commit: `README.md`, `src/index.ts` and
  // whatever `extra` puts in the seed first; its id.
  addRepository(name: string, extra?: (seed: string) => Promise<void>): Promise<string>;
  land(repositoryId: string, file: string): Promise<string>;
  bare(repositoryId: string): string;
  teardown(): Promise<void>;
}

const repoRoot = (id: string): string => path.posix.join('repos', id);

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
    const dir = await mkdtemp(path.join(tmpdir(), `rogo-intake-${what}-`));
    scratch.push(dir);
    return dir;
  };
  const sourceRoot = await temp('source');
  const dataDir = await temp('data');
  const repos = new Map<string, Repository>();
  const seeds = new Map<string, string>();
  const git = new SimpleGitService(
    sourceRoot,
    new FakeGitAuthProvider(),
    (id) => Promise.resolve(repoRoot(id)),
    () => Promise.resolve('unused'),
  );
  const checkouts = new ReadOnlyCheckouts({
    execution: processGitExecution,
    dataDir,
    stack: 'test',
    sourceRoot,
    resolveRepoRoot: (id) => Promise.resolve(repoRoot(id)),
    git,
    repositories: { findById: (id) => Promise.resolve(repos.get(id) ?? null) },
  });

  return {
    checkouts,
    sourceRoot,
    async addRepository(name, extra) {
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
      await extra?.(seed);
      await g.add('.');
      await g.commit('init');
      await simpleGit().clone(seed, origin, ['--bare']);
      seeds.set(id, seed);
      repos.set(id, repository(id, name, origin));
      return id;
    },
    async land(repositoryId, file) {
      const seed = seeds.get(repositoryId) ?? '';
      const g = simpleGit(seed);
      await writeFile(path.join(seed, file), `${file}\n`);
      await g.add('.');
      await g.commit(`add ${file}`);
      await g.push(repos.get(repositoryId)?.repoUrl ?? '', 'main');
      return (await g.raw(['rev-parse', 'HEAD'])).trim();
    },
    bare: (repositoryId) => path.join(sourceRoot, `${repoRoot(repositoryId)}.git`),
    async teardown() {
      // What a failed case left read-only is opened again, or rm cannot remove it.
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

async function checkoutAt(dir: string): Promise<{ sha: string; files: string[] } | null> {
  const marker = await lstat(path.join(dir, '.git')).catch(() => null);
  if (marker === null) return null;
  const sha = (await simpleGit(dir, SAFE_BARE).raw(['rev-parse', 'HEAD'])).trim();
  return { sha, files: (await entries(dir)).filter((name) => name !== '.git') };
}

// Opened for writing, or refused for want of permission.
async function opens(file: string, flags: string): Promise<boolean> {
  try {
    const handle = await open(file, flags);
    await handle.close();
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EACCES' || code === 'EPERM') return false;
    throw error;
  }
}

async function writable(target: string): Promise<boolean> {
  const st = await lstat(target).catch(() => null);
  if (st === null || st.isSymbolicLink()) return false;
  if (!st.isDirectory()) return opens(target, 'r+');
  const probe = path.join(target, `.probe-${randomUUID()}`);
  if (await opens(probe, 'wx')) {
    await unlink(probe);
    return true;
  }
  for (const child of await readdir(target)) {
    if (await writable(path.join(target, child))) return true;
  }
  return false;
}

describeIntakeCheckoutsContract('ReadOnlyCheckouts over real git', async () => {
  const world = await makeWorld();
  return {
    port: world.checkouts,
    addRepository: (name) => world.addRepository(name),
    land: (repositoryId, file) => world.land(repositoryId, file),
    checkoutAt,
    writable,
    entries,
    teardown: () => world.teardown(),
  };
});

describe('ReadOnlyCheckouts (real git, temp dirs)', () => {
  let world: World;

  beforeEach(async () => {
    world = await makeWorld();
  });
  afterEach(async () => {
    await world.teardown();
  });

  async function prepareOne(
    name = 'api',
    extra?: (seed: string) => Promise<void>,
  ): Promise<{ id: string; intakeId: string; sha: string; root: string; dir: string }> {
    const id = await world.addRepository(name, extra);
    const [pin] = await world.checkouts.pin([{ repositoryId: id }]);
    if (pin === undefined) throw new Error('pinned nothing');
    const intakeId = randomUUID();
    const prepared = await world.checkouts.prepare(intakeId, [pin]);
    return { id, intakeId, sha: pin.sha, root: prepared.root, dir: prepared.dirs[0]?.path ?? '' };
  }

  it('checks a symlink out as a plain file holding its target, so nothing leads out', async () => {
    const { dir } = await prepareOne('api', (seed) => symlink('../../..', path.join(seed, 'up')));

    const link = path.join(dir, 'up');
    expect((await lstat(link)).isSymbolicLink()).toBe(false);
    expect(await readFile(link, 'utf8')).toBe('../../..');
  });

  it("runs none of the repository's hooks", async () => {
    const id = await world.addRepository('api');
    const [pin] = await world.checkouts.pin([{ repositoryId: id }]);
    const hooks = path.join(world.sourceRoot, 'hooks');
    const marker = path.join(world.sourceRoot, 'hook-ran');
    await mkdir(hooks);
    await writeFile(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch "${marker}"\n`, {
      mode: 0o755,
    });
    // simple-git refuses to set `core.hooksPath` unless the instance opts in.
    const bare = simpleGit(world.bare(id), {
      ...SAFE_BARE,
      unsafe: { allowUnsafeHooksPath: true },
    });
    await bare.raw(['config', 'core.hooksPath', hooks]);
    // The hook runs on an ordinary checkout of the clone…
    await bare.raw(['worktree', 'add', '--detach', path.join(world.sourceRoot, 'plain'), 'HEAD']);
    expect(await lstat(marker).catch(() => null)).not.toBeNull();
    await rm(marker);

    // …and not on the intake's.
    await world.checkouts.prepare(randomUUID(), pin ? [pin] : []);

    expect(await lstat(marker).catch(() => null)).toBeNull();
  });

  it('refuses a pin that is not a commit id, before git sees it', async () => {
    const id = await world.addRepository('api');

    for (const sha of ['main', 'HEAD~1', '--output=/tmp/x']) {
      await expect(
        world.checkouts.prepare(randomUUID(), [{ repositoryId: id, sha }]),
      ).rejects.toThrow(/not a commit id/);
    }
    await expect(world.checkouts.behind([{ repositoryId: id, sha: '--all' }])).rejects.toThrow(
      /not a commit id/,
    );
  });

  it('leaves git working in a checkout nobody can write', async () => {
    const { dir, sha } = await prepareOne();

    const g = simpleGit(dir, SAFE_BARE);
    expect((await g.raw(['log', '-1', '--format=%H'])).trim()).toBe(sha);
    expect((await g.raw(['status', '--porcelain'])).trim()).toBe('');
  });

  it('makes a checkout again whose folder went, and removes what else was put under the root', async () => {
    const { id, intakeId, sha, root, dir } = await prepareOne();
    await unlockTree(root);
    await rm(dir, { recursive: true, force: true });
    await writeFile(path.join(root, 'notes.md'), 'mine\n');

    const again = await world.checkouts.prepare(intakeId, [{ repositoryId: id, sha }]);

    expect(await entries(again.root)).toEqual(['api']);
    expect((await checkoutAt(dir))?.sha).toBe(sha);
    expect(await writable(root)).toBe(false);
  });

  it('checks out a pinned commit its clone no longer has, fetching it first', async () => {
    const id = await world.addRepository('api');
    const [pin] = await world.checkouts.pin([{ repositoryId: id }]);
    await rm(world.bare(id), { recursive: true, force: true });

    const prepared = await world.checkouts.prepare(randomUUID(), pin ? [pin] : []);

    expect((await checkoutAt(prepared.dirs[0]?.path ?? ''))?.sha).toBe(pin?.sha);
  });

  it('release leaves the clone listing no checkout of the intake', async () => {
    const { id, intakeId } = await prepareOne();
    const listed = async (): Promise<number> => {
      const out = await simpleGit(world.bare(id), SAFE_BARE).raw([
        'worktree',
        'list',
        '--porcelain',
      ]);
      return out.split('\n').filter((line) => line.startsWith('worktree ')).length;
    };
    // The clone itself and the checkout.
    expect(await listed()).toBe(2);

    await world.checkouts.release(intakeId);

    expect(await listed()).toBe(1);
  });

  it('release while prepare runs leaves no folder', async () => {
    const id = await world.addRepository('api');
    const [pin] = await world.checkouts.pin([{ repositoryId: id }]);
    const intakeId = randomUUID();

    // Neither awaited before the other starts: the release is ordered after the prepare.
    const preparing = world.checkouts.prepare(intakeId, pin ? [pin] : []);
    const releasing = world.checkouts.release(intakeId);
    const [prepared] = await Promise.all([preparing, releasing]);

    expect(await entries(path.dirname(prepared.root))).not.toContain(intakeId);
    const list = await simpleGit(world.bare(id), SAFE_BARE).raw([
      'worktree',
      'list',
      '--porcelain',
    ]);
    expect(list.split('\n').filter((line) => line.startsWith('worktree '))).toHaveLength(1);
  });
});
