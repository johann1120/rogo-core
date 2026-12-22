// The repository checks' limits (_plans/early-lint-and-lint-limits.md 1.1–1.3, 1.6): the four
// settings as declared, the one rule for a command's limit (`commandTimeoutMs`), the limits a run
// resolves (`verificationLimitsOf`, `resolveVerificationPolicy`), and a repository-scope override
// frozen at a change request's start reaching the command.
import { describe, expect, it } from 'vitest';

import {
  commandTimeoutMs,
  resolveVerificationPolicy,
  VERIFICATION_BUDGET_MARGIN_MS,
  verificationBudgetMs,
  verificationLimitsOf,
} from '../../../src/change-requests/core/domain/verification-policy.js';
import { frozenValue } from '../../../src/platform/core/domain/settings/frozen.js';
import {
  defaultHeadlessRunCaps,
  headlessRunCapsOf,
} from '../../../src/platform/core/domain/settings/headless-limits.js';
import {
  VERIFICATION_ATTEMPT_RESERVE_MS,
  VERIFICATION_COMMAND_TIMEOUT_MS,
  VERIFICATION_LINT_TIMEOUT_MS,
  VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS,
} from '../../../src/platform/core/domain/settings/review-and-ship.js';

const LIMITS = {
  installMs: 300_000,
  lintMs: 3_000_000,
  commandMs: 300_000,
  requiredScriptMs: 1_200_000,
};

describe('the check-limit settings', () => {
  it.each([
    [
      VERIFICATION_LINT_TIMEOUT_MS,
      'review-and-ship.verification.lintTimeoutMs',
      3_000_000,
      1000,
      7_200_000,
    ],
    [
      VERIFICATION_COMMAND_TIMEOUT_MS,
      'review-and-ship.verification.commandTimeoutMs',
      300_000,
      1000,
      3_600_000,
    ],
    [
      VERIFICATION_ATTEMPT_RESERVE_MS,
      'review-and-ship.verification.attemptReserveMs',
      600_000,
      0,
      7_200_000,
    ],
    [
      VERIFICATION_REQUIRED_SCRIPT_TIMEOUT_MS,
      'review-and-ship.verification.requiredScriptTimeoutMs',
      1_200_000,
      1000,
      7_200_000,
    ],
  ])('%#: %s — default, bounds, scopes, frozen per change request', (setting, key, def, min, max) => {
    expect(setting).toMatchObject({
      key,
      owner: 'review-and-ship',
      kind: 'integer',
      default: def,
      min,
      max,
      scopes: ['global', 'customer', 'repository'],
      effect: 'change_request',
    });
  });

  it("lint's default is ten times a plain command's", () => {
    expect(VERIFICATION_LINT_TIMEOUT_MS.default).toBe(10 * VERIFICATION_COMMAND_TIMEOUT_MS.default);
  });

  it('the run caps carry them, from the frozen reader', () => {
    expect(defaultHeadlessRunCaps()).toMatchObject({
      verificationLintTimeoutMs: 3_000_000,
      verificationCommandTimeoutMs: 300_000,
      requiredVerificationTimeoutMs: 1_200_000,
      verificationReserveMs: 600_000,
    });
  });
});

describe('commandTimeoutMs — the one rule for a command’s limit', () => {
  it.each([
    [
      'the lint script by name',
      { name: 'lint', file: 'pnpm', args: ['run', 'lint'] },
      LIMITS.lintMs,
    ],
    ['a configured pnpm lint', { name: 'pnpm lint', file: 'pnpm', args: ['lint'] }, LIMITS.lintMs],
    [
      'a configured pnpm run lint',
      { name: 'pnpm run lint', file: 'pnpm', args: ['run', 'lint'] },
      LIMITS.lintMs,
    ],
    [
      'npm run lint with arguments',
      { name: 'npm run lint -- --fix', file: 'npm', args: ['run', 'lint', '--', '--fix'] },
      LIMITS.lintMs,
    ],
    ['yarn lint', { name: 'yarn lint', file: 'yarn', args: ['lint'] }, LIMITS.lintMs],
    [
      'another script that starts with lint',
      { name: 'lint:style', file: 'pnpm', args: ['run', 'lint:style'] },
      LIMITS.commandMs,
    ],
    ['eslint run directly', { name: 'eslint .', file: 'eslint', args: ['.'] }, LIMITS.commandMs],
    [
      'typecheck',
      { name: 'typecheck', file: 'pnpm', args: ['run', 'typecheck'] },
      LIMITS.commandMs,
    ],
    ['test', { name: 'test', file: 'pnpm', args: ['run', 'test'] }, LIMITS.commandMs],
    [
      'the install',
      { name: 'install', file: 'pnpm', args: ['install', '--frozen-lockfile'] },
      111_000,
    ],
  ])('%s', (_label, command, expected) => {
    expect(commandTimeoutMs(command, { ...LIMITS, installMs: 111_000 })).toBe(expected);
  });
});

describe('verificationLimitsOf and the policy', () => {
  it('no caps: the settings’ defaults', () => {
    expect(verificationLimitsOf()).toEqual(LIMITS);
  });

  it('a caller’s own plain limit (a document script’s, the completion bound) is the install’s and every command’s but lint', () => {
    expect(verificationLimitsOf(undefined, 45_000)).toEqual({
      ...LIMITS,
      installMs: 45_000,
      commandMs: 45_000,
    });
  });

  it('lint never gets less than a plain command', () => {
    expect(verificationLimitsOf({ verificationLintTimeoutMs: 60_000 }, 120_000).lintMs).toBe(
      120_000,
    );
  });

  it('completion: plain commands at min(verification.timeoutMs ?? io, io); lint at its setting', () => {
    const settings = { verification: { timeoutMs: 120_000 } };
    expect(
      resolveVerificationPolicy(settings, 'completion', { completionTimeoutMs: 300_000 }).options
        .limits,
    ).toEqual({ ...LIMITS, installMs: 120_000, commandMs: 120_000 });
    expect(
      resolveVerificationPolicy({}, 'completion', { completionTimeoutMs: 300_000 }).options.limits,
    ).toEqual(LIMITS);
  });

  it('managed: verification.timeoutMs, else the command setting; a required script its declared limit, else its setting', () => {
    const settings = {
      verification: {
        scripts: { smoke: { command: 'pnpm e2e:smoke' } },
        requiredScripts: ['smoke'],
      },
    };
    const policy = resolveVerificationPolicy(settings, 'managed', {
      caps: { requiredVerificationTimeoutMs: 900_000, verificationCommandTimeoutMs: 200_000 },
    });
    expect(policy.options.limits).toEqual({
      installMs: 200_000,
      lintMs: 3_000_000,
      commandMs: 200_000,
      requiredScriptMs: 900_000,
    });
    expect(policy.requiredScripts).toEqual([
      { name: 'smoke', command: 'pnpm e2e:smoke', timeoutMs: 900_000 },
    ]);
  });

  it('a repository-scope override frozen at the start reaches the command', () => {
    // As `ActivityExecutor.headlessRunCapsOf` reads them: the CR's snapshot, through frozenValue.
    const snapshot = {
      'review-and-ship.verification.commandTimeoutMs': 30_000,
      'review-and-ship.verification.lintTimeoutMs': 900_000,
    };
    const caps = headlessRunCapsOf((setting) => frozenValue(snapshot, setting));
    const limits = resolveVerificationPolicy({}, 'managed', { caps }).options.limits;
    expect(limits).toBeDefined();
    if (limits === undefined) return;
    expect(commandTimeoutMs({ name: 'lint', file: 'pnpm', args: ['run', 'lint'] }, limits)).toBe(
      900_000,
    );
    expect(
      commandTimeoutMs({ name: 'typecheck', file: 'pnpm', args: ['run', 'typecheck'] }, limits),
    ).toBe(30_000);
  });
});

describe('verificationBudgetMs — the bound and the start check read one number', () => {
  it('each command at its own limit, one more run of the longest, the install when it may install, and the margin', () => {
    const limits = verificationLimitsOf();
    expect(
      verificationBudgetMs(['pnpm run lint', 'pnpm run typecheck', 'pnpm run test'], true, limits),
    ).toBe(3_000_000 + 300_000 + 300_000 + 3_000_000 + 300_000 + VERIFICATION_BUDGET_MARGIN_MS);
    expect(verificationBudgetMs(['pnpm run typecheck'], false, limits)).toBe(
      300_000 + 300_000 + VERIFICATION_BUDGET_MARGIN_MS,
    );
    expect(verificationBudgetMs([], false, limits)).toBe(VERIFICATION_BUDGET_MARGIN_MS);
  });
});
