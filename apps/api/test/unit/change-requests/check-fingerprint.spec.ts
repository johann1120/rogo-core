// developer-loop-speed-and-judge-convergence 2.1, 2.2 — the check fingerprint's pure half: every
// part moves the key (the Node version and OS/arch included), and a run is kept only when every
// quick command ran and passed — never a skipped run, nor one with a command not run, timed out,
// failed on the environment or missing. The I/O half (a real worktree, a real runner) is
// `test/integration/check-fingerprint.int.spec.ts`.

import { describe, expect, it } from 'vitest';

import {
  type CheckFingerprintParts,
  checkFingerprintKey,
  compareVerificationInputs,
  deliveryArtifactPaths,
  describeDrift,
  fingerprintDigests,
  keptChecksOf,
  parseKeptChecks,
  readFingerprintInputs,
  reusedResultOf,
  verificationSettingsDigest,
} from '../../../src/change-requests/core/domain/check-fingerprint.js';
import type {
  VerificationCheck,
  VerificationResult,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';

const PARTS: CheckFingerprintParts = {
  tree: 'a'.repeat(40),
  worktree: '123:456',
  packageManager: 'pnpm',
  quickCommands: ['pnpm run lint', 'pnpm run test'],
  install: true,
  env: 'env-digest',
  declared: '',
  settings: 'settings-digest',
  node: 'v24.21.0',
  platform: 'linux arm64',
};

function check(command: string, extra: Partial<VerificationCheck> = {}): VerificationCheck {
  return {
    name: command.split(' ').at(-1) ?? command,
    command,
    exitCode: 0,
    ok: true,
    outputTail: 'ok',
    ...extra,
  };
}

function keep(result: VerificationResult) {
  return keptChecksOf({
    key: 'k',
    quickCommands: PARTS.quickCommands,
    result,
    at: new Date('2026-10-27T22:00:00Z'),
    seconds: 281,
  });
}

const PASSED: VerificationResult = {
  packageManager: 'pnpm',
  checks: [check('pnpm run lint'), check('pnpm run test')],
};

describe('the check fingerprint key', () => {
  it('is the same for the same parts, key order aside', () => {
    const reordered = Object.fromEntries(
      Object.entries(PARTS).toReversed(),
    ) as CheckFingerprintParts;
    expect(checkFingerprintKey(reordered)).toBe(checkFingerprintKey({ ...PARTS }));
  });

  it.each([
    ['the tree (any source change)', { tree: 'b'.repeat(40) }],
    ['the worktree (recreated)', { worktree: '124:789' }],
    ['the quick-command list', { quickCommands: ['pnpm run lint'] }],
    ['the package manager', { packageManager: 'npm' }],
    ['the install rule', { install: false }],
    ['the env file', { env: 'other-env' }],
    ['the declared inputs', { declared: 'declared-digest' }],
    ['the settings', { settings: 'other-settings' }],
    ['the Node version', { node: 'v24.22.0' }],
    ['the OS/arch', { platform: 'darwin arm64' }],
  ] as const)('moves with %s', (_label, change) => {
    expect(checkFingerprintKey({ ...PARTS, ...change } as CheckFingerprintParts)).not.toBe(
      checkFingerprintKey(PARTS),
    );
  });

  it('digests settings.verification whole, key order aside, and nothing else of the settings', () => {
    const a = verificationSettingsDigest({ verification: { install: false, commands: ['x'] } });
    expect(
      verificationSettingsDigest({
        verification: { commands: ['x'], install: false },
        unrelated: 1,
      }),
    ).toBe(a);
    expect(
      verificationSettingsDigest({ verification: { commands: ['y'], install: false } }),
    ).not.toBe(a);
    expect(verificationSettingsDigest({})).toBe(verificationSettingsDigest({ verification: null }));
  });
});

describe('what a run keeps', () => {
  it('keeps a run whose every quick command ran and passed', () => {
    expect(keep(PASSED)).toStrictEqual({
      key: 'k',
      at: '2026-10-27T22:00:00.000Z',
      seconds: 281,
      packageManager: 'pnpm',
      checks: [
        { name: 'lint', command: 'pnpm run lint' },
        { name: 'test', command: 'pnpm run test' },
      ],
    });
  });

  it('keeps a run with a passed install before it', () => {
    expect(
      keep({
        ...PASSED,
        checks: [check('pnpm install --frozen-lockfile', { name: 'install' }), ...PASSED.checks],
      }),
    ).not.toBeNull();
  });

  it.each([
    [
      'a skipped run (no package.json)',
      { packageManager: null, checks: [], skipped: 'no package.json' },
    ],
    [
      'a failed command',
      {
        packageManager: 'pnpm',
        checks: [check('pnpm run lint'), check('pnpm run test', { ok: false, exitCode: 1 })],
      },
    ],
    [
      'a command not run',
      {
        packageManager: 'pnpm',
        checks: [
          check('pnpm run lint'),
          check('pnpm run test', { ok: false, exitCode: -1, notRun: 'no script' }),
        ],
      },
    ],
    [
      'a timed-out command',
      {
        packageManager: 'pnpm',
        checks: [
          check('pnpm run lint'),
          check('pnpm run test', { ok: false, exitCode: -1, timedOut: true }),
        ],
      },
    ],
    [
      'an unavailable command (the environment)',
      {
        packageManager: 'pnpm',
        checks: [
          check('pnpm run lint'),
          check('pnpm run test', { environmentFailure: 'box broke' }),
        ],
      },
    ],
    [
      'a command missing from the run',
      { packageManager: 'pnpm', checks: [check('pnpm run lint')] },
    ],
    [
      'a failed install',
      {
        packageManager: 'pnpm',
        checks: [check('pnpm install', { name: 'install', ok: false, exitCode: 1 })],
      },
    ],
  ] as const)('never keeps %s', (_label, result) => {
    expect(keep(result as unknown as VerificationResult)).toBeNull();
  });

  it('reports a kept run as passed checks marked reused, and reads back what it stored', () => {
    const kept = keep(PASSED);
    if (kept === null) throw new Error('not kept');
    const reused = reusedResultOf(kept);
    expect(reused.reused).toStrictEqual({ key: 'k', at: kept.at });
    expect(reused.checks.map((c) => [c.command, c.ok, c.exitCode, c.reusedFrom])).toStrictEqual([
      ['pnpm run lint', true, 0, kept.at],
      ['pnpm run test', true, 0, kept.at],
    ]);
    expect(parseKeptChecks(structuredClone(kept))).toStrictEqual(kept);
    expect(parseKeptChecks({ key: 'k' })).toBeNull();
    expect(parseKeptChecks(null)).toBeNull();
  });
});

describe('the paths a fingerprint leaves out, and the inputs it adds', () => {
  it('leaves out the CR docs folder, whole', () => {
    expect(
      deliveryArtifactPaths('/wt', '/wt/_rogo/change-requests/CR-12-review-follow-ups'),
    ).toStrictEqual(['_rogo/change-requests/CR-12-review-follow-ups']);
    expect(deliveryArtifactPaths('/wt', '/elsewhere/CR-1')).toStrictEqual([]);
  });

  it('reads settings.verification.fingerprintInputs: globs inside the repository, none by default', () => {
    expect(readFingerprintInputs({})).toStrictEqual([]);
    expect(
      readFingerprintInputs({
        verification: { fingerprintInputs: ['generated/**', '', '/abs', '../out', 7] },
      }),
    ).toStrictEqual(['generated/**']);
  });
});

const capture = (changes: Partial<CheckFingerprintParts>) => {
  const parts = { ...PARTS, ...changes };
  return { key: checkFingerprintKey(parts), digests: fingerprintDigests(parts) };
};

describe('verification input comparison', () => {
  it.each([
    ['environment', { worktree: 'new', node: 'new', platform: 'new', env: 'secret' }],
    ['content', { tree: 'new', declared: 'new', worktree: 'new' }],
    [
      'policy',
      { quickCommands: ['secret'], packageManager: 'npm', install: false, settings: 'new' },
    ],
  ] satisfies [
    string,
    Partial<CheckFingerprintParts>,
  ][])('identifies %s without exposing values', (kind, changes) => {
    const drift = compareVerificationInputs(capture({}), capture(changes));
    expect(drift?.kind).toBe(kind);
    expect(new Set(drift?.fields)).toEqual(new Set(Object.keys(changes)));
    expect(JSON.stringify(drift)).not.toContain('secret');
    if (drift) expect(describeDrift(drift)).not.toContain('secret');
  });
  it('keeps exact legacy keys and refuses to guess on missing or extra fields', () => {
    const old = capture({});
    expect(compareVerificationInputs({ key: old.key }, old)).toBeUndefined();
    expect(compareVerificationInputs({ key: 'other' }, old)?.kind).toBe('unknown');
    expect(
      compareVerificationInputs(old, { key: 'other', digests: { ...old.digests, extra: 'x' } })
        ?.kind,
    ).toBe('unknown');
  });
});
