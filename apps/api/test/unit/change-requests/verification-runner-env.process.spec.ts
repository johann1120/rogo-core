// governed-repo-secrets Phases 2 and 7 — a repository's checks run on its
// worktree with the repo's own env file (`<product>/_local/<repo>/.env`) and
// nothing of the worker's (Rogo's) environment beyond PATH, HOME, TMPDIR and
// locale. The file is placed in the worktree at `envPath` before EVERY run, so
// an existing worktree picks up a pasted or rotated token with no hand step.
/* eslint-disable security/detect-non-literal-fs-filename -- test tmp dirs. */

import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RepoEnvSource } from '../../../src/change-requests/core/domain/repo-env.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import {
  readRepoEnvFile,
  readRepoEnvKeys,
  repositoryCommandEnv,
} from '../../../src/change-requests/infrastructure/git/repo-env.js';

const warn = vi.fn();
vi.mock('../../../src/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/logger.js')>();
  return { ...actual, getLogger: () => ({ ...actual.getLogger(), warn }) };
});

const WORKER = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/rogo',
  LC_ALL: 'C.UTF-8',
  DATABASE_URL: 'postgres://rogo:rogo-db-secret@db/rogo',
  GITHUB_APP_PRIVATE_KEY: 'rogo-app-key',
};

const warned = (event: string) =>
  warn.mock.calls.some((c) => typeof c[1] === 'string' && c[1].startsWith(event));

describe('readRepoEnvFile', () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'rogo-env-read-'));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  beforeEach(() => warn.mockClear());

  it('no file is no env, silently', async () => {
    expect(await readRepoEnvFile(path.join(dir, 'missing.env'))).toEqual({
      state: 'missing',
      raw: null,
      vars: {},
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('uses identical canonical assignments for readiness and execution and preserves raw bytes', async () => {
    const file = path.join(dir, 'exported.env');
    const raw =
      'TOKEN=\nexport\tTOKEN=secret\nTEXT="first\nexport INNER=literal\nlast"\nexport EMPTY=filled\nEMPTY=\n';
    await writeFile(file, raw);
    const actual = await readRepoEnvFile(file);
    expect(actual.raw).toBe(raw);
    expect(actual.vars).toEqual({
      TOKEN: 'secret',
      TEXT: 'first\nexport INNER=literal\nlast',
      EMPTY: '',
    });
    expect(repositoryCommandEnv(actual.vars, [], WORKER).env['TOKEN']).toBe('secret');
    expect(await readRepoEnvKeys(file)).toEqual({
      state: 'present',
      keys: ['EMPTY', 'TEXT', 'TOKEN'],
      empty: ['EMPTY'],
    });
  });

  // Root reads a mode-000 file anyway, so the case only exists for a real uid.
  it.skipIf(process.getuid?.() === 0)(
    'an unreadable file is logged, not taken for no file',
    async () => {
      const file = path.join(dir, 'locked.env');
      await writeFile(file, 'NPM_TOKEN=x\n');
      await chmod(file, 0o000);
      expect(await readRepoEnvFile(file)).toEqual({ state: 'unreadable', raw: null, vars: {} });
      expect(warned('worktree.env_unreadable')).toBe(true);
    },
  );
});

describe('ChildProcessVerificationRunner — the repo env file', () => {
  let root: string;
  let worktree: string;
  let envFile: string;
  const saved = { ...process.env };
  let source: RepoEnvSource;
  const runner = new ChildProcessVerificationRunner((crId) =>
    Promise.resolve(crId === 'cr-1' ? source : null),
  );
  const run = (command: string) =>
    runner.verify(worktree, { commands: [command], install: false, changeRequestId: 'cr-1' });

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'rogo-verify-run-'));
    worktree = path.join(root, 'wt');
    envFile = path.join(root, '_local', 'repo', '.env');
    await mkdir(path.join(worktree, 'service'), { recursive: true });
    await mkdir(path.dirname(envFile), { recursive: true });
    await writeFile(path.join(worktree, 'package.json'), '{"name":"fixture"}\n');
    await writeFile(path.join(worktree, '.gitignore'), '.env\n');
    await simpleGit(worktree).init();
    process.env['DATABASE_URL'] = WORKER.DATABASE_URL;
  });

  afterAll(async () => {
    if ('DATABASE_URL' in saved) process.env['DATABASE_URL'] = saved['DATABASE_URL'];
    else Reflect.deleteProperty(process.env, 'DATABASE_URL');
    await rm(root, { recursive: true, force: true });
  });

  beforeEach(async () => {
    warn.mockClear();
    source = { file: envFile, envPath: 'service/.env', maskKeys: [] };
    await writeFile(envFile, 'NPM_TOKEN=repo-secret-token\nDB_HOST=localhost\n');
  });

  it("runs the commands with the file's keys, secrets masked, plain config left alone", async () => {
    const token = await run('printenv NPM_TOKEN');
    expect(token.checks[0]?.outputTail).toBe('***\n');
    const host = await run('printenv DB_HOST');
    expect(host.checks[0]?.outputTail).toBe('localhost\n');
  });

  it('runs with the final exported duplicate and copies the original file byte for byte', async () => {
    const raw = 'TOKEN=\nexport\tTOKEN=secret-value\nTEXT="first\nexport INNER=literal\nlast"\n';
    await writeFile(envFile, raw);
    const result = await run('printenv TOKEN');
    expect(result.checks[0]?.ok).toBe(true);
    expect(result.checks[0]?.outputTail).toBe('***\n');
    expect(await readFile(path.join(worktree, 'service', '.env'), 'utf8')).toBe(raw);
  });

  it("never hands the commands the worker's own variables", async () => {
    const result = await run('printenv DATABASE_URL');
    expect(result.checks[0]?.ok).toBe(false);
    expect(result.checks[0]?.outputTail).not.toContain('rogo-db-secret');
  });

  it('places the file at envPath, mode 0600, and re-places a changed one on the next run', async () => {
    await run('true');
    const placed = path.join(worktree, 'service', '.env');
    expect(await readFile(placed, 'utf8')).toContain('NPM_TOKEN=repo-secret-token');
    expect((await stat(placed)).mode & 0o777).toBe(0o600);

    await writeFile(envFile, 'NPM_TOKEN=rotated-token\n');
    await run('true');
    expect(await readFile(placed, 'utf8')).toBe('NPM_TOKEN=rotated-token\n');
  });

  it('refuses to place a file git would commit — on every run', async () => {
    source = { ...source, envPath: 'service/app.env' };
    await run('true');
    await run('true');
    await expect(stat(path.join(worktree, 'service', 'app.env'))).rejects.toThrow();
    expect(
      warn.mock.calls.filter((c) => String(c[1]).startsWith('worktree.env_refused')),
    ).toHaveLength(2);
    // The keys still reach the commands: placing and injecting are separate.
    expect((await run('printenv NPM_TOKEN')).checks[0]?.outputTail).toBe('***\n');
  });

  it('refuses an envPath the settings refused, and one through a symlinked parent', async () => {
    source = { ...source, envPath: null, envPathRefused: '"../x" has a .. segment' };
    await run('true');
    expect(warned('worktree.env_path_refused')).toBe(true);

    warn.mockClear();
    const outside = await mkdtemp(path.join(tmpdir(), 'rogo-verify-outside-'));
    try {
      await symlink(outside, path.join(worktree, 'linked'));
      source = { file: envFile, envPath: 'linked/.env', maskKeys: [] };
      await run('true');
      expect(warned('worktree.env_path_refused')).toBe(true);
      await expect(stat(path.join(outside, '.env'))).rejects.toThrow();
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("does not create envPath's directory when the checkout lacks it", async () => {
    source = { ...source, envPath: 'nope/.env' };
    await run('true');
    expect(warned('worktree.env_not_placed')).toBe(true);
    await expect(stat(path.join(worktree, 'nope'))).rejects.toThrow();
  });

  it('with no changeRequestId, runs with the base alone', async () => {
    const result = await runner.verify(worktree, {
      commands: ['printenv NPM_TOKEN'],
      install: false,
    });
    expect(result.checks[0]?.ok).toBe(false);
  });
});
