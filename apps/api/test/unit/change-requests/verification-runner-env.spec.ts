// governed-repo-secrets Phases 2 and 7 — a repository's checks run on its
// worktree with the repo's own env file (`<product>/_local/<repo>/.env`) and
// nothing of the worker's (Rogo's) environment beyond PATH, HOME, TMPDIR and
// locale. The file is placed in the worktree at `envPath` before EVERY run, so
// an existing worktree picks up a pasted or rotated token with no hand step.

import { describe, expect, it, vi } from 'vitest';

import {
  parseRepoEnv,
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

describe('repositoryCommandEnv', () => {
  it("is the worker's base plus the repo file's keys — no other worker variable", () => {
    const { env, secrets } = repositoryCommandEnv(
      { NPM_TOKEN: 'repo-secret-token', PATH: '/evil', NODE_ENV: 'test', EMPTY: '' },
      [],
      WORKER,
    );
    expect(env).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/home/rogo',
      LC_ALL: 'C.UTF-8',
      NPM_TOKEN: 'repo-secret-token',
      NODE_ENV: 'test',
      EMPTY: '',
    });
    expect(secrets).toEqual(['repo-secret-token']);
  });

  it('with no file, is the base alone', () => {
    const { env, secrets } = repositoryCommandEnv({}, [], WORKER);
    expect(env).toEqual({ PATH: '/usr/bin:/bin', HOME: '/home/rogo', LC_ALL: 'C.UTF-8' });
    expect(secrets).toEqual([]);
  });
});

describe('parseRepoEnv', () => {
  it.each([
    ['TOKEN=\nexport\tTOKEN=secret\n', { TOKEN: 'secret' }],
    ['TOKEN=first\nexport TOKEN=second\nTOKEN=third\nexport\tTOKEN=last\n', { TOKEN: 'last' }],
    ['export TOKEN=secret\nTOKEN=\n', { TOKEN: '' }],
    [
      'TEXT="first\nexport TOKEN=inside\nlast"\nexport\tTOKEN=outside\n',
      { TEXT: 'first\nexport TOKEN=inside\nlast', TOKEN: 'outside' },
    ],
    [
      "TEXT='first\nexport TOKEN=inside\nlast'\nexport TOKEN=outside\n",
      { TEXT: 'first\nexport TOKEN=inside\nlast', TOKEN: 'outside' },
    ],
    ['TEXT=plain # "comment\nexport TOKEN=outside\n', { TEXT: 'plain', TOKEN: 'outside' }],
  ])('preserves source-order assignments and quoted data: %s', (raw, expected) => {
    expect(parseRepoEnv(raw)).toEqual(expected);
  });
});
