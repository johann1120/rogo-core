import { describe, expect, it } from 'vitest';

import {
  interpretVerification,
  settledByRepeat,
  wantsBase,
  wantsRepeat,
} from '../../../src/change-requests/core/domain/verification-policy.js';
import type {
  VerificationCheck,
  VerificationEvidence,
  VerificationRepeat,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';

const BASE = 'd734e29'.padEnd(40, '0');
const TEST = 'src/SimulatorScreen.test.tsx > simulator > shows the screen';
const OTHER = 'src/Other.test.tsx > other > renders';

const failed = (over: Partial<VerificationCheck> = {}): VerificationCheck => ({
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
  failingTests: [TEST],
  ...over,
});
const again = (over: Partial<VerificationRepeat> = {}): VerificationRepeat => ({
  ...failed(),
  ...over,
});
const passedAgain = again({ ok: true, exitCode: 0, outputTail: '', failingTests: [] });
const withEvidence = (
  evidence: VerificationEvidence,
  over: Partial<VerificationCheck> = {},
): VerificationCheck => failed({ evidence, ...over });
const findingOf = (check: VerificationCheck) =>
  interpretVerification({ packageManager: 'npm', checks: [check] }).findings[0];

describe('whose failure a red check is, from its evidence', () => {
  it('no evidence: unknown, as before', () => {
    const check = failed();
    expect(findingOf(check)).toMatchObject({
      kind: 'unknown',
      action: 'diagnose',
      reasonId: 'verification.attribution_unknown',
      reason: 'npm run check failed; attribution is not proved',
    });
    expect(wantsRepeat(check)).toBe(true);
    expect(wantsBase(check)).toBe(false);
  });

  it('the second run passed: the check is replaced by it and has no finding', () => {
    const check = withEvidence({
      repeat: passedAgain,
      changedFiles: ['src/Kiosk.tsx'],
      testFiles: ['src/SimulatorScreen.test.tsx'],
    });
    const settled = settledByRepeat(check);
    expect(settled).toMatchObject({
      ok: true,
      exitCode: 0,
      flaky: { exitCode: 1, failingTests: [TEST] },
    });
    expect(settled.evidence).toBeUndefined();
    expect(interpretVerification({ packageManager: 'npm', checks: [settled] })).toMatchObject({
      outcome: 'passed',
      findings: [],
    });
  });

  it('the second run passed on a test file the change edits: the first failure stays, the change’s', () => {
    const check = withEvidence({
      repeat: passedAgain,
      changedFiles: ['packages/kiosk/src/SimulatorScreen.test.tsx'],
      testFiles: ['src/SimulatorScreen.test.tsx'],
    });
    expect(settledByRepeat(check)).toBe(check);
    expect(findingOf(check)).toMatchObject({
      kind: 'candidate',
      action: 'repair_here',
      reasonId: 'verification.change_failed',
    });
  });

  it('the second run passed and no file can be read from the test’s name: it passes, recorded', () => {
    const check = withEvidence({
      repeat: passedAgain,
      changedFiles: ['src/SimulatorScreen.test.tsx'],
      testFiles: [],
    });
    expect(settledByRepeat(check).flaky).toEqual({ exitCode: 1, failingTests: [TEST] });
  });

  it.each([
    ['timed out', again({ timedOut: true }), 'the second run reached its execution limit'],
    ['did not start', again({ notRun: 'script missing' }), 'the second run did not start'],
    [
      'could not spawn',
      again({ spawnError: { code: 'ENOENT', message: 'no such file' } }),
      'the second run did not start',
    ],
    [
      'failed on the environment',
      again({ environmentFailure: 'AUTH0_ISSUER is missing' }),
      'the second run failed on the environment',
    ],
  ])('a second run that %s is missing evidence: unknown', (_name, repeat, words) => {
    const check = withEvidence({ repeat, base: { state: 'passed', baseSha: BASE, source: 'run' } });
    const finding = findingOf(check);
    expect(finding).toMatchObject({ kind: 'unknown', action: 'diagnose' });
    expect(finding?.reason).toContain(words);
    expect(settledByRepeat(check)).toBe(check);
    expect(wantsBase(check)).toBe(false);
  });

  it('failed twice and the base passed: the change’s, naming the tests red in both runs', () => {
    const check = withEvidence(
      {
        repeat: again({ failingTests: [TEST] }),
        base: { state: 'passed', baseSha: BASE, source: 'recorded' },
      },
      { failingTests: [TEST, OTHER] },
    );
    const finding = findingOf(check);
    expect(finding).toMatchObject({ kind: 'candidate', action: 'repair_here' });
    expect(finding?.reason).toContain(TEST);
    expect(finding?.reason).not.toContain(OTHER);
    expect(finding?.reason).toContain('d734e29');
  });

  it('failed twice and the base fails the same test: the base’s, parking for the environment owner', () => {
    const check = withEvidence({
      repeat: again(),
      base: { state: 'red', baseSha: BASE, source: 'run', failingTests: [TEST] },
    });
    const interpreted = interpretVerification({ packageManager: 'npm', checks: [check] });
    expect(interpreted.outcome).toBe('unavailable');
    expect(interpreted.findings[0]).toMatchObject({
      kind: 'baseline',
      action: 'environment_recovery',
      reasonId: 'verification.baseline_failed',
    });
    expect(interpreted.findings[0]?.reason).toContain('d734e29');
    expect(interpreted.findings[0]?.reason).toContain(TEST);
    expect(interpreted.findings[0]?.reason).toContain('update the base');
  });

  it('failed twice and the base fails another test: the change’s', () => {
    const check = withEvidence({
      repeat: again(),
      base: { state: 'red', baseSha: BASE, source: 'run', failingTests: [OTHER] },
    });
    const finding = findingOf(check);
    expect(finding).toMatchObject({ kind: 'candidate', action: 'repair_here' });
    expect(finding?.reason).toContain(TEST);
  });

  it('mixed: one test the base’s and one the change’s is the change’s, naming only its own', () => {
    const check = withEvidence(
      {
        repeat: again({ failingTests: [TEST, OTHER] }),
        base: { state: 'red', baseSha: BASE, source: 'run', failingTests: [OTHER] },
      },
      { failingTests: [TEST, OTHER] },
    );
    const finding = findingOf(check);
    expect(finding).toMatchObject({ kind: 'candidate', action: 'repair_here' });
    expect(finding?.reason).toContain(TEST);
    expect(finding?.reason).not.toContain(OTHER);
  });

  it('no test names on a side: the command is compared, so a red base is the base’s', () => {
    for (const [here, base] of [
      [[], []],
      [[TEST], []],
      [[], [OTHER]],
    ] as const) {
      const check = withEvidence(
        {
          repeat: again({ failingTests: [...here] }),
          base: { state: 'red', baseSha: BASE, source: 'run', failingTests: [...base] },
        },
        { failingTests: [...here] },
      );
      expect(findingOf(check)).toMatchObject({ kind: 'baseline' });
    }
  });

  it('failed twice with no base evidence: unknown, saying the base was not checked', () => {
    const check = withEvidence({ repeat: again() });
    expect(findingOf(check)?.reason).toContain('the base was not checked');
    expect(findingOf(check)).toMatchObject({ kind: 'unknown', action: 'diagnose' });
    expect(wantsBase(check)).toBe(true);
    expect(wantsRepeat(check)).toBe(false);
  });

  it('an unavailable base: unknown, naming why', () => {
    const check = withEvidence({
      repeat: again(),
      base: { state: 'unavailable', reason: 'npm ci reached its execution limit' },
    });
    expect(findingOf(check)).toMatchObject({ kind: 'unknown', action: 'diagnose' });
    expect(findingOf(check)?.reason).toContain(
      'the base could not be checked: npm ci reached its execution limit',
    );
  });

  it('evidence that could not be gathered says which', () => {
    const check = withEvidence({ missing: 'the tree changed before the second run' });
    expect(findingOf(check)?.reason).toBe(
      'npm run check failed; attribution is not proved: the tree changed before the second run',
    );
  });

  it('a timeout, an environment failure, a check that did not run and a lockfile mismatch read as before, whatever the evidence', () => {
    const evidence: VerificationEvidence = {
      repeat: again(),
      base: { state: 'passed', baseSha: BASE, source: 'run' },
    };
    expect(findingOf(withEvidence(evidence, { timedOut: true }))?.kind).toBe('timeout');
    expect(findingOf(withEvidence(evidence, { environmentFailure: 'no network' }))?.kind).toBe(
      'environment',
    );
    expect(findingOf(withEvidence(evidence, { notRun: 'no script' }))?.kind).toBe('not_run');
    const lockfile = withEvidence(evidence, {
      name: 'install',
      command: 'pnpm install',
      outputTail: 'ERR_PNPM_OUTDATED_LOCKFILE',
    });
    expect(findingOf(lockfile)?.reasonId).toBe('verification.lockfile_mismatch');
    for (const check of [
      failed({ timedOut: true }),
      failed({ environmentFailure: 'no network' }),
      failed({ notRun: 'no script' }),
      lockfile,
    ])
      expect(wantsRepeat(check)).toBe(false);
  });
});
