import { describe, expect, it, vi } from 'vitest';

import type { RepoEnvKeyRepository } from '../../../src/change-requests/core/domain/repo-env-keys.js';
import {
  aggregateSystemStatus,
  refusesNewWork,
} from '../../../src/platform/core/domain/system-status.js';
import {
  RepoEnvReadinessCheck,
  type RepoEnvReadinessDeps,
} from '../../../src/platform/core/health/RepoEnvReadinessCheck.js';

const REPO: RepoEnvKeyRepository = {
  id: 'sample',
  name: 'sample-repo',
  clonePath: 'customer/product/_repos/sample-repo',
  defaultBranch: 'main',
  settings: {},
};

function subject(overrides: Partial<RepoEnvReadinessDeps> = {}) {
  return new RepoEnvReadinessCheck({
    repositories: () => Promise.resolve([REPO]),
    requiredKeys: () => Promise.resolve({ keys: ['AUTH0_ISSUER', 'HEALTH_TOKEN'] }),
    readEnv: () =>
      Promise.resolve({ state: 'present', keys: ['AUTH0_ISSUER', 'HEALTH_TOKEN'], empty: [] }),
    ...overrides,
  });
}

function secretBearingFailure(): never {
  throw new Error('AUTH0_ISSUER=secret-value');
}

describe('RepoEnvReadinessCheck', () => {
  it('passes when required keys are populated and remains operational', async () => {
    const check = subject();
    expect(check.id).toBe('repos.env');
    expect(check.blocking).toBe(false);
    const result = await check.run();
    expect(result).toEqual({ passed: true, detail: 'sample-repo: ok' });
    expect(aggregateSystemStatus([{ ...result, blocking: check.blocking }])).toBe('operational');
  });

  it.each([
    ['missing', 'missing file'],
    ['unreadable', 'unreadable'],
    ['unavailable', 'unavailable'],
  ] as const)('reports a %s environment without exposing its reader reason', async (state, text) => {
    const check = subject({
      readEnv: () => Promise.resolve({ state, reason: 'HEALTH_TOKEN=secret-value' }),
    });
    const result = await check.run();
    expect(result).toEqual({ passed: false, detail: `sample-repo: ${text}` });
    const status = aggregateSystemStatus([{ ...result, blocking: check.blocking }]);
    expect(status).toBe('degraded');
    expect(refusesNewWork(status)).toBe(false);
  });

  it('reports missing required key names', async () => {
    expect(
      await subject({
        readEnv: () => Promise.resolve({ state: 'present', keys: ['HEALTH_TOKEN'], empty: [] }),
      }).run(),
    ).toEqual({ passed: false, detail: 'sample-repo: missing keys: AUTH0_ISSUER' });
  });

  it('reports empty required key names, ignoring unrelated empty keys', async () => {
    expect(
      await subject({
        readEnv: () =>
          Promise.resolve({
            state: 'present',
            keys: ['AUTH0_ISSUER', 'HEALTH_TOKEN', 'OPTIONAL'],
            empty: ['HEALTH_TOKEN', 'OPTIONAL'],
          }),
      }).run(),
    ).toEqual({ passed: false, detail: 'sample-repo: empty keys: HEALTH_TOKEN' });
  });

  it('reports missing and empty keys together', async () => {
    expect(
      await subject({
        readEnv: () =>
          Promise.resolve({ state: 'present', keys: ['HEALTH_TOKEN'], empty: ['HEALTH_TOKEN'] }),
      }).run(),
    ).toEqual({
      passed: false,
      detail: 'sample-repo: missing keys: AUTH0_ISSUER, empty keys: HEALTH_TOKEN',
    });
  });

  it('needs no file for a repo without required keys, even outside _repos/', async () => {
    const readEnv = vi.fn(() => Promise.resolve({ state: 'unavailable' as const }));
    expect(
      await subject({
        repositories: () => Promise.resolve([{ ...REPO, clonePath: '/fixtures/sample-repo.git' }]),
        requiredKeys: () => Promise.resolve({ keys: [] }),
        readEnv,
      }).run(),
    ).toEqual({ passed: true, detail: 'sample-repo: none needed' });
    expect(readEnv).not.toHaveBeenCalled();
  });

  it('fails an outside-_repos clone when a required checks file is unavailable', async () => {
    expect(
      await subject({
        repositories: () => Promise.resolve([{ ...REPO, clonePath: '/fixtures/sample-repo.git' }]),
        readEnv: () => Promise.resolve({ state: 'unavailable', reason: 'outside _repos/' }),
      }).run(),
    ).toEqual({ passed: false, detail: 'sample-repo: unavailable' });
  });

  it('does not mistake an unreadable required-key source for no requirements', async () => {
    const readEnv = vi.fn(() => Promise.resolve({ state: 'missing' as const }));
    expect(
      await subject({
        requiredKeys: () => Promise.resolve({ keys: [], error: 'AUTH0_ISSUER=secret-value' }),
        readEnv,
      }).run(),
    ).toEqual({ passed: false, detail: 'sample-repo: required keys unreadable' });
    expect(readEnv).not.toHaveBeenCalled();
  });

  it.each([
    'requiredKeys',
    'readEnv',
  ] as const)('contains thrown %s errors without exposing values or losing other repos', async (reader) => {
    const check = subject({
      repositories: () => Promise.resolve([REPO, { ...REPO, id: 'other', name: 'other' }]),
      ...(reader === 'requiredKeys'
        ? {
            requiredKeys: (repo) =>
              repo.id === REPO.id ? secretBearingFailure() : Promise.resolve({ keys: [] }),
          }
        : {
            readEnv: (repo) =>
              repo.id === REPO.id
                ? secretBearingFailure()
                : Promise.resolve({
                    state: 'present' as const,
                    keys: ['AUTH0_ISSUER', 'HEALTH_TOKEN'],
                    empty: [],
                  }),
          }),
    });
    const result = await check.run();
    expect(result.passed).toBe(false);
    expect(result.detail).toBe(
      `sample-repo: ${reader === 'requiredKeys' ? 'required keys unreadable' : 'unreadable'}; other: ${reader === 'requiredKeys' ? 'none needed' : 'ok'}`,
    );
  });

  it('lists failures first and each group alphabetically, independent of input order', async () => {
    const result = await subject({
      repositories: () =>
        Promise.resolve(
          ['z-pass', 'b-fail', 'a-pass', 'a-fail'].map((name) => ({ ...REPO, id: name, name })),
        ),
      requiredKeys: (repo) =>
        Promise.resolve({ keys: repo.name.endsWith('fail') ? ['HEALTH_TOKEN'] : [] }),
      readEnv: () => Promise.resolve({ state: 'missing' }),
    }).run();
    expect(result).toEqual({
      passed: false,
      detail:
        'a-fail: missing file; b-fail: missing file; a-pass: none needed; z-pass: none needed',
    });
  });

  it('passes when no repositories are governed', async () => {
    expect(await subject({ repositories: () => Promise.resolve([]) }).run()).toEqual({
      passed: true,
      detail: 'no governed repositories',
    });
  });

  it('does not expose errors listing repositories', async () => {
    const { cause, ...served } = await subject({
      repositories: () => {
        throw new Error('database password=secret-value');
      },
    }).run();
    expect(served).toEqual({ passed: false, detail: 'governed repositories: unavailable' });
    // The error is kept as the outcome's cause, for the report's log line alone: the report
    // strips it before serving (run-logging 14.2).
    expect(cause).toBeInstanceOf(Error);
  });
});
