// chats-read-code 1.5 — `ensureBareClone` runs one at a time per repository in
// one process, waits for the one before it only so long, and absorbs a lost
// ref-lock race on the fetch. The queue cases need no git: the injected
// `resolveRepoRoot` is the first thing a run does, so when it is called says
// when the run started, and rejecting it settles the run.
/* eslint-disable security/detect-non-literal-fs-filename */

import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() }) };
});

// Real git in temp dirs: a ref lock another fetch holds when ours starts, let
// go before the first retry (500 ms), costs one retry and nothing else.
describe('SimpleGitService.ensureBareClone — a lost ref-lock race (real git)', () => {
  const SAFE_BARE = { config: ['safe.bareRepository=all', 'safe.directory=*'] };
  let dirs: string[];

  afterEach(async () => {
    await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })));
  });

  it('retries the fetch and mirrors origin once the lock is gone', async () => {
    const sourceRoot = await mkdtemp(path.join(tmpdir(), 'rogo-bare-lock-source-'));
    const seed = await mkdtemp(path.join(tmpdir(), 'rogo-bare-lock-seed-'));
    const originDir = await mkdtemp(path.join(tmpdir(), 'rogo-bare-lock-origin-'));
    dirs = [sourceRoot, seed, originDir];
    const originBare = path.join(originDir, 'origin.git');

    const g = simpleGit(seed);
    await g.init(['-b', 'main']);
    await g.addConfig('user.email', 'rogo-bot@example.com');
    await g.addConfig('user.name', 'Rogo Bot');
    await writeFile(path.join(seed, 'README.md'), 'one\n');
    await g.add('.');
    await g.commit('one');
    await simpleGit().clone(seed, originBare, ['--bare']);

    const svc = new SimpleGitService(
      sourceRoot,
      new FakeGitAuthProvider(),
      (id) => Promise.resolve(path.posix.join('repos', id)),
      () => Promise.resolve('cr-1-x'),
    );
    await svc.ensureBareClone('repo-1', originBare);

    // Origin moves, so the next fetch must update refs/remotes/origin/main —
    // whose lock another process holds when it starts.
    await writeFile(path.join(seed, 'README.md'), 'two\n');
    await g.add('.');
    await g.commit('two');
    await g.push(originBare, 'main');
    const tip = (await g.revparse(['HEAD'])).trim();
    const bare = path.join(sourceRoot, 'repos', 'repo-1.git');
    const lock = path.join(bare, 'refs', 'remotes', 'origin', 'main.lock');
    await writeFile(lock, '');
    const release = setTimeout(() => {
      void unlink(lock);
    }, 200);

    try {
      await svc.ensureBareClone('repo-1', originBare);
    } finally {
      clearTimeout(release);
    }
    const mirrored = (await simpleGit(bare, SAFE_BARE).revparse(['origin/main'])).trim();
    expect(mirrored).toBe(tip);
  });
});
