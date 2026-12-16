// A git failure that means "absent" stays quiet; one that means "broken" is logged, and either
// way the caller answers what it always did (failure-logging-and-diagnosis 5.4). The errors are
// git's own: each case provokes the failure on a real repository in a temp folder. The lines are
// read off the base logger's stream, as in logger-errors.spec.ts. The cases that need no process —
// an error built in place — are git-failure.spec.ts, in the gate.

/* eslint-disable security/detect-non-literal-fs-filename -- a temp sandbox */

import { execFile, execFileSync } from 'node:child_process';
import { lstat, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import pino from 'pino';
import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { getLogger } from '../../../src/logger.js';
import { FakeGitAuthProvider } from '../../../src/shared/core/ports/__fakes__/FakeGitAuthProvider.js';
import {
  classifyGitError,
  fsFallback,
  noteFsFailure,
  noteGitFailure,
} from '../../../src/shared/infrastructure/git/git-failure.js';
import { SimpleGitService } from '../../../src/shared/infrastructure/git/SimpleGitService.js';

type Line = Record<string, unknown>;

const base = getLogger() as unknown as Record<symbol, unknown>;
const logger = getLogger();
let original: unknown;
let level: string;
let lines: Line[];

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();
}

// What a rejected git command threw.
async function failureOf(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected git to fail');
}

const NOWHERE_SHA = '1234567890123456789012345678901234567890';

let sandbox: string;
let work: string;
let sourceRoot: string;

beforeEach(async () => {
  lines = [];
  original = base[pino.symbols.streamSym];
  level = logger.level;
  logger.level = 'debug';
  base[pino.symbols.streamSym] = {
    write: (chunk: string) => {
      lines.push(JSON.parse(chunk) as Line);
    },
  };

  sandbox = await mkdtemp(path.join(os.tmpdir(), 'git-failure-'));
  work = path.join(sandbox, 'work');
  sourceRoot = path.join(sandbox, 'source');
  execFileSync('mkdir', ['-p', work, sourceRoot]);
  git(work, 'init', '-q', '-b', 'main');
  await writeFile(path.join(work, 'README.md'), 'base\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'base');
  git(work, 'branch', 'cr-1');
  // The clone Rogo keeps: `<sourceRoot>/<clone root>.git`.
  git(sandbox, 'clone', '-q', '--bare', work, path.join(sourceRoot, 'r.git'));
});

afterEach(async () => {
  base[pino.symbols.streamSym] = original;
  logger.level = level;
  execFileSync('chmod', ['-R', 'u+w', sandbox]);
  await rm(sandbox, { recursive: true, force: true });
});

function service(): SimpleGitService {
  return new SimpleGitService(
    sourceRoot,
    new FakeGitAuthProvider(),
    () => Promise.resolve('r'),
    () => Promise.resolve('cr-1-x'),
    undefined,
    'unknown',
  );
}

const warnings = (): Line[] => lines.filter((line) => line['msg'] === 'git.failed');

describe('classifyGitError on real git errors', () => {
  it('reads "not there" as absent', async () => {
    const g = simpleGit(work);
    const absent = [
      await failureOf(() => g.raw(['show', 'HEAD:missing.txt'])),
      await failureOf(() => g.raw(['show', 'HEAD:missing/deeper.txt'])),
      await failureOf(() => g.raw(['rev-parse', '--verify', 'nope^{commit}'])),
      await failureOf(() => g.raw(['log', 'nope'])),
      await failureOf(() => g.raw(['merge-base', 'HEAD', 'nope'])),
      await failureOf(() => g.raw(['show', '-s', NOWHERE_SHA])),
      await failureOf(() => g.raw(['rev-list', '--parents', '-n', '1', NOWHERE_SHA])),
      await failureOf(() => g.raw(['ls-tree', '-r', '--name-only', NOWHERE_SHA])),
      await failureOf(() => g.raw(['branch', '-D', 'nope'])),
      await failureOf(() => g.raw(['worktree', 'remove', '--force', path.join(sandbox, 'gone')])),
      await failureOf(() => g.raw(['branch', '--set-upstream-to=origin/nope', 'main'])),
      await failureOf(() => g.raw(['add', 'nope'])),
      await failureOf(() => stat(path.join(sandbox, 'no-such-file'))),
    ];
    expect(absent.map((error) => classifyGitError(error))).toEqual(absent.map(() => 'absent'));
  });

  it("reads a child process's silent non-zero exit (`cat-file -e`) as absent", async () => {
    const error = await failureOf(() =>
      promisify(execFile)('git', ['cat-file', '-e', NOWHERE_SHA], { cwd: work }),
    );
    expect(classifyGitError(error)).toBe('absent');
  });

  it('reads a held index lock, a ref lock and a config lock as broken', async () => {
    const g = simpleGit(work);
    await writeFile(path.join(work, '.git', 'index.lock'), '');
    await writeFile(path.join(work, 'new.txt'), 'x\n');
    const index = await failureOf(() => g.raw(['add', 'new.txt']));
    await rm(path.join(work, '.git', 'index.lock'));

    await writeFile(path.join(work, '.git', 'refs', 'heads', 'cr-1.lock'), '');
    const ref = await failureOf(() => g.raw(['branch', '-D', 'cr-1']));
    await rm(path.join(work, '.git', 'refs', 'heads', 'cr-1.lock'));

    await writeFile(path.join(work, '.git', 'config.lock'), '');
    const config = await failureOf(() => g.raw(['config', 'x.y', '1']));
    await rm(path.join(work, '.git', 'config.lock'));

    expect([index, ref, config].map((error) => classifyGitError(error))).toEqual([
      'broken',
      'broken',
      'broken',
    ]);
  });

  it('reads a corrupt object as broken, though git also calls it "Not a valid object name"', async () => {
    const head = git(work, 'rev-parse', 'HEAD');
    const loose = path.join(work, '.git', 'objects', head.slice(0, 2), head.slice(2));
    execFileSync('chmod', ['u+w', loose]);
    await writeFile(loose, 'garbage');
    const error = await failureOf(() => simpleGit(work).raw(['cat-file', '-p', 'HEAD']));
    expect((error as Error).message).toMatch(/inflate|unable to unpack/);
    expect(classifyGitError(error)).toBe('broken');
  });

  it('reads an unreachable remote as broken', async () => {
    const error = await failureOf(() =>
      simpleGit(work).raw(['fetch', path.join(sandbox, 'no-such-remote'), 'main']),
    );
    expect(classifyGitError(error)).toBe('broken');
  });

  it('is quiet on what one call site expects, and only there', async () => {
    const g = simpleGit(work);
    git(work, 'checkout', '-q', '-b', 'side');
    await writeFile(path.join(work, 'side.txt'), 'side\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'side');
    git(work, 'checkout', '-q', 'main');
    await writeFile(path.join(work, 'main.txt'), 'main\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'main');
    git(work, 'checkout', '-q', 'side');
    const diverged = await failureOf(() => g.raw(['merge', '--ff-only', 'main']));
    expect(classifyGitError(diverged)).toBe('broken');
    expect(classifyGitError(diverged, { expected: [/not possible to fast-forward/i] })).toBe(
      'absent',
    );

    const notARepo = await failureOf(() => simpleGit(sandbox).raw(['rev-parse', 'HEAD']));
    expect(classifyGitError(notARepo)).toBe('broken');
    expect(classifyGitError(notARepo, { notARepositoryIsAbsent: true })).toBe('absent');

    const notEmpty = Object.assign(new Error('ENOTEMPTY: directory not empty'), {
      code: 'ENOTEMPTY',
    });
    expect(classifyGitError(notEmpty)).toBe('broken');
    expect(classifyGitError(notEmpty, { expected: [/ENOTEMPTY/] })).toBe('absent');
  });
});

describe('noteGitFailure', () => {
  it('stays silent on a missing path', async () => {
    const error = await failureOf(() => simpleGit(work).raw(['show', 'HEAD:missing.txt']));
    expect(noteGitFailure(error, { op: 'read' })).toBe('absent');
    expect(warnings()).toEqual([]);
  });

  it('logs a locked index at warn, with the command and stderr', async () => {
    await writeFile(path.join(work, '.git', 'index.lock'), '');
    await writeFile(path.join(work, 'new.txt'), 'x\n');
    const error = await failureOf(() => simpleGit(work).raw(['add', 'new.txt']));
    expect(noteGitFailure(error, { op: 'stage', changeRequestId: 'cr-9' })).toBe('broken');
    const [line, ...rest] = warnings();
    expect(rest).toEqual([]);
    expect(line).toMatchObject({
      level: 'warn',
      op: 'stage',
      changeRequestId: 'cr-9',
      command: 'git add new.txt',
    });
    expect(line?.['stderr']).toMatch(/index\.lock': File exists/);
    expect(line?.['err']).toMatchObject({ type: 'GitError' });
  });
});

describe('SimpleGitService answers as before, and says when the clone is broken', () => {
  it('reads a path absent at a sha as null, silently', async () => {
    const sha = git(work, 'rev-parse', 'HEAD');
    await expect(service().readFileAtSha('repo-1', sha, 'missing.txt')).resolves.toBeNull();
    await expect(service().headSha('repo-1', 'no-such-branch')).resolves.toBeNull();
    expect(warnings()).toEqual([]);
  });

  it('reads a corrupt object as null too, and logs it', async () => {
    const bare = path.join(sourceRoot, 'r.git');
    const sha = git(work, 'rev-parse', 'HEAD');
    // `clone` of a local path hard-links the objects; corrupt only the clone's copy.
    const loose = path.join(bare, 'objects', sha.slice(0, 2), sha.slice(2));
    const packs = await readdir(path.join(bare, 'objects', 'pack'));
    expect(packs).toEqual([]);
    await rm(loose, { force: true });
    await writeFile(loose, 'garbage');
    await expect(service().readFileAtSha('repo-1', sha, 'README.md')).resolves.toBeNull();
    expect(warnings()).toEqual([
      expect.objectContaining({ op: 'readFileAtSha', command: `git show ${sha}:README.md` }),
    ]);
  });

  it('removes a CR worktree that is already gone silently, and logs a branch it cannot delete', async () => {
    await service().removeWorktree('repo-1', 'cr-1', 'no-such-branch');
    expect(warnings()).toEqual([]);

    const lock = path.join(sourceRoot, 'r.git', 'refs', 'heads', 'cr-1.lock');
    await writeFile(lock, '');
    await expect(service().removeWorktree('repo-1', 'cr-1', 'cr-1')).resolves.toBeUndefined();
    expect(warnings()).toEqual([
      expect.objectContaining({
        op: 'dropWorktree.branch',
        changeRequestId: 'cr-1',
        branch: 'cr-1',
        command: 'git branch -D cr-1',
      }),
    ]);
  });
});

// run-logging 10.3: an fs catch keeps its outcome — "not there" a debug line, anything else a warn
// with `err` — the errors provoked on real paths.
describe('noteFsFailure / fsFallback', () => {
  it('reads a missing path as absent, at debug, and answers the fallback', async () => {
    const missing = path.join(sandbox, 'nope');
    await expect(
      lstat(missing).catch(fsFallback(null, { op: 'probe', path: missing })),
    ).resolves.toBeNull();
    expect(lines.filter((line) => line['msg'] === 'fs.op.failed')).toEqual([]);
    expect(lines.filter((line) => line['msg'] === 'fs.path.absent')).toEqual([
      expect.objectContaining({ level: 'debug', op: 'probe', path: missing, code: 'ENOENT' }),
    ]);
  });

  it('logs anything else at warn with err, and still answers the fallback', async () => {
    // Reading a directory as a file: EISDIR, not an absence unless the site says so.
    await expect(
      readFile(work, 'utf8').catch(fsFallback(null, { op: 'read', path: work })),
    ).resolves.toBeNull();
    expect(lines.filter((line) => line['msg'] === 'fs.op.failed')).toEqual([
      expect.objectContaining({
        level: 'warn',
        op: 'read',
        path: work,
        err: expect.objectContaining({ code: 'EISDIR' }),
      }),
    ]);
  });

  it('takes the codes that mean absent from the site', async () => {
    const error = await failureOf(() => readFile(work, 'utf8'));
    expect(noteFsFailure(error, { op: 'read', absent: ['EISDIR'] })).toBe('absent');
    const notDir = await failureOf(() => lstat(path.join(sandbox, 'work', 'README.md', 'x')));
    expect(noteFsFailure(notDir, { op: 'under-a-file', absent: ['ENOENT'] })).toBe('broken');
  });
});
