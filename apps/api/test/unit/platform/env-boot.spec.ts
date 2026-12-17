// The boot guards in `env.ts` (`bootEnv`, run once at import on `process.env`)
// end the process on a misconfiguration. Each test here runs `bootEnv` on a
// stubbed environment with `process.exit` turned into a throw, so a refusal is
// an assertion instead of a dead worker.
//
// Pinned: the triage LLM step is retired (llm-provider-design D13) — the boot
// refuses `TRIAGE_LLM` on — and the plan-adherence judge's opt-in no longer
// asks for an Anthropic API key, because Claude runs on the subscription only.

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { bootEnv } from '../../../src/env.js';

class ExitCalled extends Error {
  constructor(readonly code: number | string | null | undefined) {
    super(`process.exit(${String(code)})`);
  }
}

function boot(): Promise<void> {
  return Promise.resolve().then(() => {
    bootEnv(process.env);
  });
}

describe('env boot guards', () => {
  let errors: string[];
  let exit: MockInstance<typeof process.exit>;

  beforeEach(() => {
    errors = [];
    exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new ExitCalled(code);
    });
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(' '));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('allows the local access keys file only outside production', () => {
    const config = {
      ...process.env,
      AUTH_BYPASS: 'false',
      SITE_ACCESS_KEYS_FILE: '/data/rogo/keys.json',
    };
    expect(bootEnv({ ...config, NODE_ENV: 'development' }).SITE_ACCESS_KEYS_FILE).toBe(
      config.SITE_ACCESS_KEYS_FILE,
    );
    expect(() => bootEnv({ ...config, NODE_ENV: 'production' })).toThrow(ExitCalled);
    expect(errors.join(' ')).toContain('SITE_ACCESS_KEYS_FILE');
  });

  it('defaults the shared application pool and accepts an explicit limit', () => {
    const defaults = { ...process.env };
    delete defaults['DATABASE_POOL_MAX'];
    expect(bootEnv(defaults).DATABASE_POOL_MAX).toBe(10);
    expect(bootEnv({ ...defaults, DATABASE_POOL_MAX: '37' }).DATABASE_POOL_MAX).toBe(37);
  });
  it.each([
    '0',
    '-1',
    '1.5',
    'bad',
    'Infinity',
  ])('refuses invalid database pool limit %s', (value) => {
    expect(() => bootEnv({ ...process.env, DATABASE_POOL_MAX: value })).toThrow(ExitCalled);
    expect(errors.join('\n')).toContain('DATABASE_POOL_MAX');
  });

  it('defaults the unpublished API metrics port and accepts an explicit valid port', () => {
    const defaults = { ...process.env };
    delete defaults['API_METRICS_PORT'];
    expect(bootEnv(defaults).API_METRICS_PORT).toBe(4502);
    expect(bootEnv({ ...defaults, API_METRICS_PORT: '4503' }).API_METRICS_PORT).toBe(4503);
  });

  it.each(['0', '-1', '1.5', '65536', 'bad'])('refuses invalid API metrics port %s', (value) => {
    expect(() => bootEnv({ ...process.env, API_METRICS_PORT: value })).toThrow(ExitCalled);
    expect(errors.join('\n')).toContain('API_METRICS_PORT');
  });

  it('refuses TRIAGE_LLM on — the triage LLM step is retired', async () => {
    vi.stubEnv('TRIAGE_LLM', 'true');

    await expect(boot()).rejects.toThrow(ExitCalled);
    expect(exit).toHaveBeenCalledWith(1);
    expect(errors.join('\n')).toMatch(/TRIAGE_LLM is retired/);
  });

  // The one env.ts variable with no default: every stack sets it, and the boot refuses without it.
  it('refuses a boot without WEBHOOK_RECONCILE_INTERVAL_MS — it has no default', async () => {
    // undefined is vitest's "unset this var" signal — intentional, not useless.
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('WEBHOOK_RECONCILE_INTERVAL_MS', undefined);

    await expect(boot()).rejects.toThrow(ExitCalled);
    expect(exit).toHaveBeenCalledWith(1);
    expect(errors.join('\n')).toContain('WEBHOOK_RECONCILE_INTERVAL_MS: ');
  });

  it('boots with TRIAGE_LLM unset', async () => {
    vi.stubEnv('TRIAGE_LLM', '');

    await expect(boot()).resolves.toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });

  // The dev grants file (_plans/mvp-rework/12-authorize-by-permissions.md, A1) is a bypass seam.
  it('refuses ROGO_DEV_GRANTS_FILE in production', async () => {
    vi.stubEnv('AUTH_BYPASS', 'false');
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('ROGO_DEV_GRANTS_FILE', '/data/rogo/dev-grants.json');

    await expect(boot()).rejects.toThrow(ExitCalled);
    expect(errors.join('\n')).toMatch(/ROGO_DEV_GRANTS_FILE is set in NODE_ENV=production/);
  });

  it('requires named operators with stored grants and rejects unknown adapters', () => {
    const config = bootEnv({
      ...process.env,
      ROGO_GRANTS: 'stored',
      ROGO_ALL_ACCESS_SUBJECTS: ' dev-bypass-user,auth0|abc, ',
    });
    expect(config.ROGO_GRANTS).toBe('stored');
    expect(config.ROGO_ALL_ACCESS_SUBJECTS).toEqual(['dev-bypass-user', 'auth0|abc']);
    expect(() => bootEnv({ ...process.env, ROGO_GRANTS: 'typo' })).toThrow(ExitCalled);
    expect(() =>
      bootEnv({ ...process.env, ROGO_GRANTS: 'stored', ROGO_ALL_ACCESS_SUBJECTS: '' }),
    ).toThrow(ExitCalled);
  });

  it('reads an empty ROGO_DEV_GRANTS_FILE (the .env.example line) as unset', () => {
    vi.stubEnv('ROGO_DEV_GRANTS_FILE', '');

    const env = bootEnv(process.env);
    expect(env.ROGO_DEV_GRANTS_FILE).toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });

  it('reads the empty GitHub App lines of .env.prod.example as unset', () => {
    const env = bootEnv({
      ...process.env,
      GITHUB_APP_ID: '',
      GITHUB_APP_PRIVATE_KEY: '',
      GITHUB_APP_INSTALLATION_ID: '',
    });
    expect(env.GITHUB_APP_ID).toBeUndefined();
    expect(env.GITHUB_APP_PRIVATE_KEY).toBeUndefined();
    expect(env.GITHUB_APP_INSTALLATION_ID).toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });

  it('boots the plan-adherence judge with no Anthropic API key', async () => {
    vi.stubEnv('CONSISTENCY_ORACLE_LLM', 'true');
    // undefined is vitest's "unset this var" signal — intentional, not useless.
    // eslint-disable-next-line unicorn/no-useless-undefined
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);

    await expect(boot()).resolves.toBeUndefined();
    expect(exit).not.toHaveBeenCalled();
  });
});
