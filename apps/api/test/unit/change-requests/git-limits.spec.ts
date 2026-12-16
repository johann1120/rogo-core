import { afterEach, describe, expect, it } from 'vitest';

import {
  gitLimitsForCr,
  gitLimitsOf,
} from '../../../src/change-requests/core/domain/git-limits.js';
import {
  GIT_PUSH_MAX_RETRIES,
  GIT_PUSH_RETRY_BACKOFF_COEFFICIENT,
  GIT_PUSH_RETRY_INITIAL_DELAY_MS,
  GIT_PUSH_RETRY_MAX_DELAY_MS,
  GITHUB_MERGE_ATTEMPTS,
  GITHUB_MERGE_BACKOFF_MS,
} from '../../../src/platform/core/domain/settings/review-and-ship.js';
import { GLOBAL_SCOPE } from '../../../src/platform/core/domain/settings/setting.js';
import {
  registerFrozenSettings,
  resetFrozenSettings,
} from '../../../src/platform/core/ports/FrozenSettings.port.js';
import { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';

afterEach(() => {
  resetFrozenSettings();
});

describe('a change request’s frozen git limits', () => {
  it('reads every bound and delay from the declared settings', () => {
    expect(
      gitLimitsOf({
        [GIT_PUSH_MAX_RETRIES.key]: 7,
        [GIT_PUSH_RETRY_INITIAL_DELAY_MS.key]: 3,
        [GIT_PUSH_RETRY_BACKOFF_COEFFICIENT.key]: 4,
        [GIT_PUSH_RETRY_MAX_DELAY_MS.key]: 99,
        [GITHUB_MERGE_ATTEMPTS.key]: 9,
        [GITHUB_MERGE_BACKOFF_MS.key]: 17,
      }),
    ).toEqual({
      push: { maxRetries: 7, initialDelayMs: 3, backoffCoefficient: 4, maxDelayMs: 99 },
      mergeAttempts: 9,
      mergeBackoffMs: 17,
    });
  });

  it('keeps each CR’s snapshot when later runs acquire different policy', async () => {
    const frozen = new FakeFrozenSettings();
    registerFrozenSettings(frozen);
    const policy = new FakeSettings({ settings: [GIT_PUSH_MAX_RETRIES, GITHUB_MERGE_ATTEMPTS] });
    await policy.set(GIT_PUSH_MAX_RETRIES.key, GLOBAL_SCOPE, 1, 'operator');
    await policy.set(GITHUB_MERGE_ATTEMPTS.key, GLOBAL_SCOPE, 2, 'operator');
    await frozen.record('old-cr', await policy.snapshot(GLOBAL_SCOPE));
    await policy.set(GIT_PUSH_MAX_RETRIES.key, GLOBAL_SCOPE, 6, 'operator');
    await policy.set(GITHUB_MERGE_ATTEMPTS.key, GLOBAL_SCOPE, 8, 'operator');
    await frozen.record('new-cr', await policy.snapshot(GLOBAL_SCOPE));
    await policy.set(GIT_PUSH_MAX_RETRIES.key, GLOBAL_SCOPE, 20, 'operator');
    await policy.set(GITHUB_MERGE_ATTEMPTS.key, GLOBAL_SCOPE, 20, 'operator');
    expect(await gitLimitsForCr('old-cr')).toMatchObject({
      push: { maxRetries: 1 },
      mergeAttempts: 2,
    });
    expect(await gitLimitsForCr('new-cr')).toMatchObject({
      push: { maxRetries: 6 },
      mergeAttempts: 8,
    });
    expect(await gitLimitsForCr('old-cr')).toMatchObject({
      push: { maxRetries: 1 },
      mergeAttempts: 2,
    });
  });

  it('uses the same declarations for missing or invalid older snapshot values', () => {
    const defaults = gitLimitsOf(null);
    expect(defaults.push.maxRetries).toBe(GIT_PUSH_MAX_RETRIES.default);
    expect(defaults.mergeAttempts).toBe(GITHUB_MERGE_ATTEMPTS.default);
    expect(
      gitLimitsOf({
        [GIT_PUSH_MAX_RETRIES.key]: -1,
        [GITHUB_MERGE_ATTEMPTS.key]: '2',
      }),
    ).toEqual(defaults);
  });
});
