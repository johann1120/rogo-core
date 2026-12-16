// governed-repo-secrets 7b / 7e — which `envPath` a repository may name, and
// which of its env file's values are secrets. An app `.env` is mostly config:
// masking `localhost` or `true` would shred the failure tails that become gate
// comments, so only secret-named keys and URLs carrying a password are masked.

import { describe, expect, it } from 'vitest';

import {
  envPathRefusal,
  masked,
  readRepoEnvSettings,
  secretsOf,
} from '../../../src/change-requests/core/domain/repo-env.js';

describe('envPathRefusal', () => {
  it.each(['.env', 'service/.env', 'apps/api/.env.local'])('allows %s', (p) => {
    expect(envPathRefusal(p)).toBeNull();
  });

  it.each([
    ['../.env', 'has a .. segment'],
    ['service/../../x', 'has a .. segment'],
    ['/etc/passwd', 'is absolute'],
    ['service/', 'names a directory'],
    ['./.env', 'is not normalized'],
    ['service//.env', 'is not normalized'],
    [String.raw`service\.env`, 'has a backslash or NUL'],
    ['', 'is empty'],
  ])('refuses %j (%s)', (p, why) => {
    expect(envPathRefusal(p)).toBe(why);
  });
});

describe('readRepoEnvSettings', () => {
  it('defaults to .env at the worktree root, no extra mask keys', () => {
    expect(readRepoEnvSettings({})).toEqual({ envPath: '.env', maskKeys: [] });
  });

  it('reads envPath and maskKeys beside the other verification keys', () => {
    expect(
      readRepoEnvSettings({
        verification: { commands: ['npm test'], envPath: 'service/.env', maskKeys: ['SALT', 1] },
      }),
    ).toEqual({ envPath: 'service/.env', maskKeys: ['SALT'] });
  });

  it('refuses an envPath outside the worktree, saying why', () => {
    expect(readRepoEnvSettings({ verification: { envPath: '../x/.env' } })).toEqual({
      envPath: null,
      envPathRefused: '"../x/.env" has a .. segment',
      maskKeys: [],
    });
  });
});

describe('secretsOf / masked', () => {
  const appEnv = {
    NODE_ENV: 'development',
    PORT: '3000',
    DB_HOST: 'localhost',
    FEATURE_X: 'true',
    NPM_TOKEN: 'npm_abcdef123456',
    JWT_SECRET: 'jwt-signing-secret',
    STRIPE_API_KEY: 'sk_test_1234',
    DATABASE_URL: 'postgres://app:db-pass-99@localhost:5432/app',
    PUBLIC_URL: 'https://example.com/app',
    SALT: 'pepper-and-salt',
  };

  it('masks by key name and URL userinfo, never plain config', () => {
    const secrets = secretsOf(appEnv);
    expect(secrets).toEqual(
      expect.arrayContaining([
        'npm_abcdef123456',
        'jwt-signing-secret',
        'sk_test_1234',
        'postgres://app:db-pass-99@localhost:5432/app',
        'db-pass-99',
      ]),
    );
    for (const plain of ['development', '3000', 'localhost', 'true', 'https://example.com/app']) {
      expect(secrets).not.toContain(plain);
    }
    expect(secrets).not.toContain('pepper-and-salt');
  });

  it('a per-repo maskKeys adds keys', () => {
    expect(secretsOf(appEnv, ['SALT'])).toContain('pepper-and-salt');
  });

  it('leaves the failure tail readable around what it masks', () => {
    const tail =
      'connect ECONNREFUSED localhost:5432 (postgres://app:db-pass-99@localhost:5432/app)\n' +
      'password authentication failed: db-pass-99\nNODE_ENV=development FEATURE_X=true';
    expect(masked(tail, secretsOf(appEnv))).toBe(
      'connect ECONNREFUSED localhost:5432 (***)\n' +
        'password authentication failed: ***\nNODE_ENV=development FEATURE_X=true',
    );
  });
});
