import type { CrViewBaseVerification } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { interpretVerification } from '../../../src/change-requests/core/domain/verification-policy.js';
import type {
  VerificationCheck,
  VerificationResult,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  type BaseEvidenceSource,
  type FailureEvidenceInput,
  gatherFailureEvidence,
} from '../../../src/change-requests/core/verification/failure-evidence.js';
import {
  FakeVerificationRunner,
  type FakeVerifyHandler,
} from '../../../src/shared/core/ports/__fakes__/FakeVerificationRunner.js';

const TREE = '/work/cr';
const BASE_DIR = '/work/cr.base';
const BASE = 'd734e29'.padEnd(40, '0');
const TEST = 'src/SimulatorScreen.test.tsx > simulator > shows the screen';
const OTHER = 'src/Other.test.tsx > other > renders';
const limits = { installMs: 1000, lintMs: 2000, commandMs: 1000, requiredScriptMs: 3000 };
const smoke = { name: 'browser-smoke', command: 'npm run e2e:smoke', timeoutMs: 3000 };
const visual = { name: 'visual', command: 'npm run visual', timeoutMs: 3000 };

const red = (over: Partial<VerificationCheck> = {}): VerificationCheck => ({
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
  failingTests: [TEST],
  ...over,
});
const unnamed: VerificationCheck = {
  name: 'check',
  command: 'npm run check',
  ok: false,
  exitCode: 1,
  outputTail: ` FAIL  ${TEST}`,
};
const green = (over: Partial<VerificationCheck> = {}): VerificationCheck => ({
  name: 'check',
  command: 'npm run check',
  ok: true,
  exitCode: 0,
  outputTail: '',
  ...over,
});
const resultOf = (...checks: VerificationCheck[]): VerificationResult => ({
  packageManager: 'npm',
  checks,
});

function gather(
  first: VerificationResult,
  handler: FakeVerifyHandler,
  over: Partial<FailureEvidenceInput> = {},
) {
  const runner = new FakeVerificationRunner(handler);
  const options: VerifyOptions = { limits, changeRequestId: 'cr-1', install: true };
  const done = gatherFailureEvidence({
    result: first,
    runner,
    worktreePath: TREE,
    options,
    before: { key: 'tree-1', quickCommands: ['npm run check'] },
    fingerprint: () => Promise.resolve({ key: 'tree-1', quickCommands: ['npm run check'] }),
    changedFiles: () => Promise.resolve(['src/Kiosk.tsx']),
    want: {},
    ...over,
  });
  return { runner, done };
}

function baseSource(over: Partial<BaseEvidenceSource> & { removed?: string[] } = {}) {
  const removed = over.removed ?? [];
  const opened: string[] = [];
  const source: BaseEvidenceSource = {
    baseSha: () => Promise.resolve(BASE),
    recorded: () => Promise.resolve(null),
    open: (sha) => {
      opened.push(sha);
      return Promise.resolve({
        path: BASE_DIR,
        remove: () => {
          removed.push(sha);
          return Promise.resolve();
        },
      });
    },
    ...over,
  };
  return { source, opened, removed };
}

function fact(over: Partial<CrViewBaseVerification> = {}): CrViewBaseVerification {
  return {
    baseSha: BASE,
    outcome: 'passed',
    red: [],
    reason: null,
    ran: ['check'],
    durationMs: 10,
    at: '2026-12-22T10:00:00.000Z',
    checks: [{ name: 'check', state: 'passed', reason: null }],
    checksKey: 'developer-checks@1:key',
    ...over,
  };
}

describe('a failed check’s second run on the same tree', () => {
  it('fail then pass: the check is replaced by its second run, the first failure recorded on it', async () => {
    const { runner, done } = gather(resultOf(red()), () => resultOf(green()));
    const result = await done;
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]).toMatchObject({
      worktreePath: TREE,
      options: {
        commands: ['npm run check'],
        install: false,
        limits,
        changeRequestId: 'cr-1',
      },
    });
    expect(runner.calls[0]?.options?.requiredScripts).toBeUndefined();
    expect(result.checks).toMatchObject([
      { name: 'check', ok: true, exitCode: 0, flaky: { exitCode: 1, failingTests: [TEST] } },
    ]);
    expect(interpretVerification(result)).toMatchObject({ outcome: 'passed', findings: [] });
  });

  it('fail then pass in a test file the change edits: the first failure stays, the change’s', async () => {
    const { done } = gather(resultOf(red()), () => resultOf(green()), {
      changedFiles: () => Promise.resolve(['packages/kiosk/src/SimulatorScreen.test.tsx']),
    });
    const result = await done;
    expect(result.checks[0]).toMatchObject({ ok: false, evidence: { repeat: { ok: true } } });
    expect(interpretVerification(result).findings).toMatchObject([
      { kind: 'candidate', action: 'repair_here' },
    ]);
  });

  it('fail then pass, the change’s files unreadable: the evidence is missing and says so', async () => {
    const { done } = gather(resultOf(red()), () => resultOf(green()), {
      changedFiles: () => Promise.reject(new Error('git is unavailable')),
    });
    const result = await done;
    expect(interpretVerification(result).findings[0]).toMatchObject({ kind: 'unknown' });
    expect(interpretVerification(result).reason).toContain('git is unavailable');
  });

  it('fail twice: the second result is the check’s evidence, and without a base it stays unknown', async () => {
    const { runner, done } = gather(
      resultOf(green({ name: 'lint', command: 'npm run lint' }), red()),
      () => resultOf(unnamed),
    );
    const result = await done;
    expect(runner.calls).toHaveLength(1);
    expect(result.checks[0]).toEqual(green({ name: 'lint', command: 'npm run lint' }));
    expect(result.checks[1]).toMatchObject({
      ok: false,
      evidence: { repeat: { ok: false, exitCode: 1, failingTests: [TEST] } },
    });
    expect(interpretVerification(result).findings).toMatchObject([
      { kind: 'unknown', action: 'diagnose' },
    ]);
  });

  it('does not infer stability when recapture fails', async () => {
    const { runner, done } = gather(resultOf(red()), () => resultOf(green()), {
      fingerprint: () => Promise.resolve(null),
    });
    expect((await done).verificationDrift?.kind).toBe('unknown');
    expect(runner.calls).toHaveLength(0);
  });

  it('discards a diagnostic pass if verification inputs moved during the repeat', async () => {
    const keys = ['tree-1', 'tree-2'];
    const { runner, done } = gather(resultOf(red()), () => resultOf(green()), {
      fingerprint: () => Promise.resolve({ key: keys.shift() ?? 'unexpected', quickCommands: [] }),
    });
    const result = await done;
    expect(runner.calls).toHaveLength(1);
    expect(result.checks[0]).toMatchObject({ ok: false, failingTests: [TEST] });
    expect(result.checks[0]?.flaky).toBeUndefined();
    expect(interpretVerification(result).outcome).toBe('unavailable');
  });

  it('a second run that timed out is missing evidence', async () => {
    const { done } = gather(resultOf(red()), () => resultOf(red({ timedOut: true })));
    const finding = interpretVerification(await done).findings[0];
    expect(finding).toMatchObject({ kind: 'unknown', action: 'diagnose' });
    expect(finding?.reason).toContain('the second run reached its execution limit');
  });

  it('the tree changed between the runs: nothing runs again, and the evidence says so', async () => {
    const { runner, done } = gather(resultOf(red()), () => resultOf(green()), {
      fingerprint: () => Promise.resolve({ key: 'tree-2', quickCommands: ['npm run check'] }),
    });
    const result = await done;
    expect(runner.calls).toHaveLength(0);
    expect(result.checks[0]?.evidence).toEqual({
      missing: 'Verification inputs differ, but the changed fields are unknown',
    });
    expect(interpretVerification(result).reason).toContain('changed fields are unknown');
  });

  it.each([
    ['no fingerprint was taken before', { before: null }],
  ])('a fingerprint that is not known (%s) still lets the second run run', async (_name, over) => {
    const { runner, done } = gather(resultOf(red()), () => resultOf(green()), over);
    expect((await done).checks[0]?.flaky).toBeDefined();
    expect(runner.calls).toHaveLength(1);
  });

  it.each([
    ['timed out', red({ timedOut: true })],
    ['failed on the environment', red({ environmentFailure: 'no network' })],
    ['did not run', red({ notRun: 'no script', exitCode: -1 })],
    [
      'was a lockfile mismatch',
      red({
        name: 'install',
        command: 'npm ci',
        outputTail: 'package.json and package-lock.json are in sync',
      }),
    ],
  ])('a first run that %s gets no second run', async (_name, check) => {
    const first = resultOf(check);
    const { runner, done } = gather(first, () => resultOf(green()));
    expect(await done).toBe(first);
    expect(runner.calls).toHaveLength(0);
  });

  it('a plain failure beside two required scripts: neither script runs again', async () => {
    const options: VerifyOptions = {
      limits,
      changeRequestId: 'cr-1',
      requiredScripts: [smoke, visual],
      runOwner: { repositoryId: 'repo-1', changeRequestId: 'cr-1', activityRecordId: 'rec-1' },
      specManifest: ['e2e/new.spec.ts'],
    };
    const { runner, done } = gather(
      resultOf(red(), green({ name: smoke.name, command: smoke.command })),
      () => resultOf(green()),
      { options },
    );
    await done;
    expect(runner.calls).toHaveLength(1);
    expect(runner.calls[0]?.options).toEqual({
      commands: ['npm run check'],
      install: false,
      limits,
      changeRequestId: 'cr-1',
    });
  });

  it('a failed required script runs again alone, with its manifest and owner', async () => {
    const owner = { repositoryId: 'repo-1', changeRequestId: 'cr-1', activityRecordId: 'rec-1' };
    const options: VerifyOptions = {
      limits,
      changeRequestId: 'cr-1',
      requiredScripts: [smoke, visual],
      runOwner: owner,
      specManifest: ['e2e/new.spec.ts'],
    };
    const { runner, done } = gather(
      resultOf(green(), red({ name: smoke.name, command: smoke.command })),
      () => resultOf(green({ name: smoke.name, command: smoke.command })),
      { options },
    );
    const result = await done;
    expect(runner.calls[0]?.options).toEqual({
      commands: [smoke.command],
      install: false,
      limits,
      changeRequestId: 'cr-1',
      requiredScripts: [smoke],
      runOwner: owner,
      specManifest: ['e2e/new.spec.ts'],
    });
    expect(result.checks[1]).toMatchObject({ name: smoke.name, ok: true, flaky: { exitCode: 1 } });
  });

  it('stopped by its signal: the evidence is missing', async () => {
    const stop = new AbortController();
    const { done } = gather(
      resultOf(red()),
      () => {
        stop.abort(new Error('the step was stopped'));
        return resultOf(green());
      },
      { options: { limits, changeRequestId: 'cr-1', signal: stop.signal } },
    );
    const result = await done;
    expect(result.checks[0]).toMatchObject({ ok: false });
    expect(result.checks[0]?.evidence?.repeat).toBeUndefined();
    expect(result.checks[0]?.evidence?.missing).toContain('stopped');
  });

  it('decides nothing for a run that passed', async () => {
    const first = resultOf(green());
    const { runner, done } = gather(first, () => resultOf(green()));
    expect(await done).toBe(first);
    expect(runner.calls).toHaveLength(0);
  });
});

const twice: FakeVerifyHandler = (worktreePath) =>
  worktreePath === BASE_DIR ? resultOf(green()) : resultOf(red());

describe('a failed check’s evidence from the current base', () => {
  it('is not asked where the caller does not want it', async () => {
    const { runner, done } = gather(resultOf(red()), twice);
    const result = await done;
    expect(runner.calls.map((call) => call.worktreePath)).toEqual([TREE]);
    expect(result.checks[0]?.evidence?.base).toBeUndefined();
  });

  it('is not asked for a check that passed on its second run', async () => {
    const { source, opened } = baseSource();
    const { done } = gather(resultOf(red()), () => resultOf(green()), { want: { base: source } });
    expect((await done).checks[0]?.flaky).toBeDefined();
    expect(opened).toEqual([]);
  });

  it('the stored fact for the current base that passed the command answers, and nothing runs on the base', async () => {
    const { source, opened } = baseSource({ recorded: () => Promise.resolve(fact()) });
    const { runner, done } = gather(resultOf(red()), twice, { want: { base: source } });
    const result = await done;
    expect(opened).toEqual([]);
    expect(runner.calls.map((call) => call.worktreePath)).toEqual([TREE]);
    expect(result.checks[0]?.evidence?.base).toEqual({
      state: 'passed',
      baseSha: BASE,
      source: 'recorded',
    });
    expect(interpretVerification(result).findings).toMatchObject([
      { kind: 'candidate', action: 'repair_here' },
    ]);
  });

  it('a stored fact for another base does not answer: the command runs on the base', async () => {
    const { source, opened, removed } = baseSource({
      recorded: () => Promise.resolve(fact({ baseSha: 'a'.repeat(40) })),
    });
    const { runner, done } = gather(resultOf(red()), twice, { want: { base: source } });
    const result = await done;
    expect(opened).toEqual([BASE]);
    expect(removed).toEqual([BASE]);
    expect(runner.calls[1]).toMatchObject({
      worktreePath: BASE_DIR,
      options: {
        commands: ['npm run check'],
        baseCommit: BASE,
        changeRequestId: 'cr-1',
        limits,
      },
    });
    expect(runner.calls[1]?.options?.install).toBeUndefined();
    expect(result.checks[0]?.evidence?.base).toEqual({
      state: 'passed',
      baseSha: BASE,
      source: 'run',
    });
  });

  it('a stored fact that does not cover the command does not answer: the command runs on the base', async () => {
    const { source, opened } = baseSource({
      recorded: () =>
        Promise.resolve(
          fact({
            ran: ['check:quick'],
            checks: [{ name: 'check:quick', state: 'passed', reason: null }],
          }),
        ),
    });
    const { done } = gather(resultOf(red()), twice, { want: { base: source } });
    expect((await done).checks[0]?.evidence?.base).toMatchObject({
      state: 'passed',
      source: 'run',
    });
    expect(opened).toEqual([BASE]);
  });

  it('a base that moved while collecting: its evidence is discarded', async () => {
    let reads = 0;
    const { source, removed } = baseSource({
      baseSha: () => Promise.resolve(reads++ === 0 ? BASE : 'c'.repeat(40)),
    });
    const { done } = gather(resultOf(red()), twice, { want: { base: source } });
    const result = await done;
    expect(result.checks[0]?.evidence?.base).toBeUndefined();
    expect(result.checks[0]?.evidence?.missing).toBe('the base moved while it was being checked');
    expect(removed).toEqual([BASE]);
    expect(interpretVerification(result).findings).toMatchObject([{ kind: 'unknown' }]);
  });

  it('the base is red on the same test: the base’s', async () => {
    const { source } = baseSource();
    const { done } = gather(resultOf(red()), () => resultOf(red()), { want: { base: source } });
    const result = await done;
    expect(result.checks[0]?.evidence?.base).toEqual({
      state: 'red',
      baseSha: BASE,
      source: 'run',
      failingTests: [TEST],
    });
    expect(interpretVerification(result)).toMatchObject({
      outcome: 'unavailable',
      findings: [{ kind: 'baseline', reasonId: 'verification.baseline_failed' }],
    });
  });

  it('the stored fact is red on the same test: the base’s, with nothing run on the base', async () => {
    const { source, opened } = baseSource({
      recorded: () =>
        Promise.resolve(
          fact({
            outcome: 'red',
            red: [
              {
                name: 'check',
                command: 'npm run check',
                exitCode: 1,
                output: ` FAIL  ${TEST}`,
                failingTests: [TEST],
              },
            ],
            checks: [{ name: 'check', state: 'failed', reason: 'failed' }],
          }),
        ),
    });
    const { done } = gather(resultOf(red()), () => resultOf(red()), { want: { base: source } });
    expect(interpretVerification(await done).findings).toMatchObject([{ kind: 'baseline' }]);
    expect(opened).toEqual([]);
  });

  it('the base is red on another test: the change’s', async () => {
    const { source } = baseSource();
    const { done } = gather(
      resultOf(red()),
      (worktreePath) =>
        worktreePath === BASE_DIR
          ? resultOf(red({ outputTail: ` FAIL  ${OTHER}`, failingTests: [OTHER] }))
          : resultOf(red()),
      { want: { base: source } },
    );
    expect(interpretVerification(await done).findings).toMatchObject([
      { kind: 'candidate', action: 'repair_here' },
    ]);
  });

  it.each([
    [
      'its install failed',
      (): VerificationResult =>
        resultOf(
          red({ name: 'install', command: 'npm ci', outputTail: 'ENOSPC', failingTests: [] }),
        ),
      'the base failed install before the command ran',
    ],
    [
      'the command timed out there',
      (): VerificationResult => resultOf(red({ timedOut: true })),
      'reached its execution limit',
    ],
    [
      'there was nothing to run',
      (): VerificationResult => ({ packageManager: null, checks: [], skipped: 'no package.json' }),
      'no package.json',
    ],
  ])('the base is unavailable (%s): unknown, saying why', async (_name, onBase, words) => {
    const { source, removed } = baseSource();
    const { done } = gather(
      resultOf(red()),
      (worktreePath) => (worktreePath === BASE_DIR ? onBase() : resultOf(red())),
      { want: { base: source } },
    );
    const result = await done;
    expect(result.checks[0]?.evidence?.base).toMatchObject({ state: 'unavailable' });
    const finding = interpretVerification(result).findings[0];
    expect(finding).toMatchObject({ kind: 'unknown', action: 'diagnose' });
    expect(finding?.reason).toContain('the base could not be checked');
    expect(finding?.reason).toContain(words);
    expect(removed).toEqual([BASE]);
  });

  it('a base checkout that cannot be opened is unavailable, never a pass', async () => {
    const { source } = baseSource({ open: () => Promise.reject(new Error('disk is full')) });
    const { done } = gather(resultOf(red()), twice, { want: { base: source } });
    expect((await done).checks[0]?.evidence?.base).toEqual({
      state: 'unavailable',
      reason: 'disk is full',
    });
  });

  it('two failed commands share one base checkout, removed once', async () => {
    const { source, opened, removed } = baseSource();
    const lint = red({ name: 'lint', command: 'npm run lint', failingTests: [], outputTail: 'x' });
    const { runner, done } = gather(
      resultOf(lint, red()),
      (worktreePath, options) => {
        const command = options?.commands?.[0];
        const check = command === 'npm run lint' ? lint : red();
        return worktreePath === BASE_DIR
          ? resultOf({ ...check, ok: true, exitCode: 0 })
          : resultOf(check);
      },
      { want: { base: source } },
    );
    const result = await done;
    expect(opened).toEqual([BASE]);
    expect(removed).toEqual([BASE]);
    expect(runner.calls).toHaveLength(4);
    expect(interpretVerification(result).findings.map((finding) => finding.kind)).toEqual([
      'candidate',
      'candidate',
    ]);
  });
});
