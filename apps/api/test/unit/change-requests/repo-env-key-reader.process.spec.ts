// biome-ignore-all lint/suspicious/noTemplateCurlyInString: literal npm configuration interpolation.
/* eslint-disable security/detect-non-literal-fs-filename -- temporary test fixtures. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, describe, expect, it } from 'vitest';

import type { RepoEnvKeyRepository } from '../../../src/change-requests/core/domain/repo-env-keys.js';
import { RepoEnvKeyReader } from '../../../src/change-requests/infrastructure/git/RepoEnvKeyReader.js';
import { readRepoEnvKeys } from '../../../src/change-requests/infrastructure/git/repo-env.js';

const repo: RepoEnvKeyRepository = {
  id: 'r',
  name: 'repo',
  clonePath: 'customer/product/_repos/repo',
  defaultBranch: 'main',
  settings: {},
};

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
describe('real env key reads', () => {
  it('detects quoted whitespace, empty values and duplicate names without returning values', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'repo-env-keys-'));
    dirs.push(dir);
    const file = path.join(dir, '.env');
    await writeFile(file, 'TOKEN=private-value\nEMPTY=\nSPACE="  "\nTOKEN=rotated-secret\n');
    const result = await readRepoEnvKeys(file);
    expect(result).toEqual({
      state: 'present',
      keys: ['EMPTY', 'SPACE', 'TOKEN'],
      empty: ['EMPTY', 'SPACE'],
    });
    expect(JSON.stringify(result)).not.toContain('private-value');
    expect(JSON.stringify(result)).not.toContain('rotated-secret');
    expect(await readRepoEnvKeys(path.join(dir, 'absent'))).toEqual({ state: 'missing' });
  });

  it('default I/O falls back when no bare clone exists', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'repo-env-key-source-'));
    dirs.push(root);
    const edit = path.join(root, repo.clonePath ?? '');
    await mkdir(edit, { recursive: true });
    await writeFile(path.join(edit, '.env.checks.example'), 'REQUIRED=\n');
    await writeFile(path.join(edit, '.npmrc'), 'token=${NPM_TOKEN}\n');
    expect(await new RepoEnvKeyReader(root).requiredKeys(repo)).toEqual({
      keys: ['NPM_TOKEN', 'REQUIRED'],
    });
  });

  it('default I/O reads a real cached origin ref without fetching', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'repo-env-cached-'));
    dirs.push(root);
    const edit = path.join(root, repo.clonePath ?? '');
    await mkdir(edit, { recursive: true });
    await writeFile(path.join(edit, '.env.checks.example'), 'CACHED=secret-value\n');
    const git = simpleGit(edit);
    await git.init();
    await git.addConfig('user.name', 'Fixture');
    await git.addConfig('user.email', 'fixture@example.test');
    await git.add('.env.checks.example');
    await git.commit('fixture');
    await git.clone(edit, `${edit}.git`, ['--bare']);
    await simpleGit(`${edit}.git`, { config: ['safe.bareRepository=all'] }).raw([
      'update-ref',
      'refs/remotes/origin/main',
      'HEAD',
    ]);
    await writeFile(path.join(edit, '.env.checks.example'), 'EDIT=ignored\n');
    expect(await new RepoEnvKeyReader(root).requiredKeys(repo)).toEqual({ keys: ['CACHED'] });
  });
});
