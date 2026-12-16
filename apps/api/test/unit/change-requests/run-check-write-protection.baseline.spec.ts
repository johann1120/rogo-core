// Baseline (_plans/cr-throughput-review-and-verification.md 0.3, "Behaviour to
// preserve"): a reviewer's `run_check` must not change the code it judges.
// Pinned here, as model-step-tools Phase 6 moved `run_check` onto the run-bound check owner
// (`core/verification/check-runs.ts`, `check-requests.ts`):
//   - what `run_check` asks the runner for — never an install, guarded (`undoWrites`) for a
//     reviewer and not for the developer, the CR's id for its env file, the run's signal, and the
//     check resolved in code to a named invocation (the `diff` kinds left with Phase 4);
//   - how a write the guard could NOT put back is reported to the reviewer,
//     on every result shape (ran, not run, skipped).
// `run-check.spec.ts` covers the package-manager choice and the put-back path on the real runner.

// Its real-process cases are `run-check-write-protection.baseline.process.spec.ts`, in the `real` project (_plans/fake-only-build-gate.md).

import { afterEach, describe, expect, it } from 'vitest';

import type {
  IVerificationRunner,
  VerificationResult,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { closeRunChecks } from '../../../src/change-requests/core/verification/check-runs.js';
import { checksOn } from '../../_helpers/run-tools.js';

const NOTE =
  'This check wrote to the worktree. Rogo put back what it could — a check must not change ' +
  "the code under review; none of these files is part of the developer's change.";

interface Call {
  worktreePath: string;
  options: VerifyOptions | undefined;
}

// A runner that answers `result` and records what it was asked.
function fakeRunner(result: VerificationResult): { runner: IVerificationRunner; calls: Call[] } {
  const calls: Call[] = [];
  const runner: IVerificationRunner = {
    verify: (worktreePath, options) => {
      calls.push({ worktreePath, options });
      return Promise.resolve(result);
    },
  };
  return { runner, calls };
}

let n = 0;

async function runCheck(
  runner: IVerificationRunner,
  dir: string,
  check: string,
  over: { crId?: string; undoWrites?: boolean } = {},
): Promise<Record<string, unknown>> {
  n += 1;
  const checks = checksOn(
    runner,
    {
      worktreePath: dir,
      changeRequestId: over.crId ?? 'cr-7',
      activityRecordId: `rec-${String(n)}`,
    },
    over.undoWrites === undefined ? {} : { undoWrites: over.undoWrites },
  );
  return (await checks.run({ check: check as never }, 5000)) as unknown as Record<string, unknown>;
}

const PASSED: VerificationResult = {
  packageManager: 'npm',
  checks: [{ name: 'x', command: 'x', exitCode: 0, ok: true, outputTail: 'fine' }],
};

const LIMITS = {
  installMs: 300_000,
  lintMs: 3_000_000,
  commandMs: 300_000,
  requiredScriptMs: 1_200_000,
};

afterEach(() => {
  for (let i = 0; i <= n; i += 1) closeRunChecks(`rec-${String(i)}`);
});

describe('run_check baseline — what the runner is asked for', () => {
  it.each([
    ['typecheck', [{ name: 'typecheck', script: 'typecheck' }]],
    ['lint', [{ name: 'lint', script: 'lint' }]],
    ['test', [{ name: 'test', script: 'test' }]],
  ] as const)('%s runs with install: false, undoWrites: true and the CR id', async (check, invocations) => {
    const { runner, calls } = fakeRunner(PASSED);
    await runCheck(runner, '/wt/cr-7', check);
    expect(calls).toEqual([
      {
        worktreePath: '/wt/cr-7',
        options: {
          install: false,
          // The settings' defaults: lint's own limit, every other command's (Phase 1 of
          // _plans/early-lint-and-lint-limits.md).
          limits: LIMITS,
          invocations,
          changeRequestId: 'cr-7',
          signal: expect.any(AbortSignal),
          undoWrites: true,
        },
      },
    ]);
  });

  it('the developer’s checks are its own tree: not guarded', async () => {
    const { runner, calls } = fakeRunner(PASSED);
    await runCheck(runner, '/wt/cr-7', 'test', { undoWrites: false });
    expect(calls[0]?.options).not.toHaveProperty('undoWrites');
  });

  it('the diff kinds are gone: git’s own tools answer them', async () => {
    const { runner, calls } = fakeRunner(PASSED);
    await expect(runCheck(runner, '/wt', 'diff')).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe('run_check baseline — a write that could not be put back is reported', () => {
  it('names each write, put back or NOT, in the runner’s order, with the note', async () => {
    const { runner } = fakeRunner({
      ...PASSED,
      writes: [
        { path: 'big.bin', change: 'modified', undone: false },
        { path: 'pnpm-lock.yaml', change: 'created', undone: true },
        { path: 'src/a.ts', change: 'deleted', undone: false },
      ],
    });
    const result = await runCheck(runner, '/wt', 'test');
    expect(result).toMatchObject({
      check: 'test',
      state: 'passed',
      results: {
        commands: [{ name: 'x', command: 'x', status: 'passed', exitCode: 0 }],
        worktreeWrites: [
          'big.bin (modified, could NOT be put back)',
          'pnpm-lock.yaml (created, put back)',
          'src/a.ts (deleted, could NOT be put back)',
        ],
      },
      writesNote: NOTE,
    });
  });

  it('a check that did not run still reports what was written', async () => {
    const { runner } = fakeRunner({
      packageManager: 'npm',
      checks: [
        {
          name: 'lint',
          command: 'npm run lint',
          exitCode: -1,
          ok: false,
          outputTail: 'not run: package.json has no "lint" script',
          notRun: 'not run: package.json has no "lint" script',
        },
      ],
      writes: [{ path: 'out.txt', change: 'created', undone: false }],
    });
    expect(await runCheck(runner, '/wt', 'lint')).toMatchObject({
      check: 'lint',
      results: {
        commands: [
          {
            name: 'lint',
            command: 'npm run lint',
            status: 'not_run',
            reason: 'not run: package.json has no "lint" script',
          },
        ],
        notRun: ['lint'],
        worktreeWrites: ['out.txt (created, could NOT be put back)'],
      },
      writesNote: NOTE,
    });
  });

  it('a skipped run (no check at all) still reports what was written', async () => {
    const { runner } = fakeRunner({
      packageManager: null,
      checks: [],
      skipped: 'no package.json',
      writes: [{ path: 'x', change: 'modified', undone: false }],
    });
    expect(await runCheck(runner, '/wt', 'test')).toMatchObject({
      check: 'test',
      state: 'skipped',
      results: {
        skipped: 'no package.json',
        worktreeWrites: ['x (modified, could NOT be put back)'],
      },
      writesNote: NOTE,
    });
  });

  it('no writes, or an empty list, adds neither worktreeWrites nor the note', async () => {
    const none = await runCheck(fakeRunner(PASSED).runner, '/wt', 'test');
    expect(none['results']).not.toHaveProperty('worktreeWrites');
    expect(none).not.toHaveProperty('writesNote');
    const empty = await runCheck(fakeRunner({ ...PASSED, writes: [] }).runner, '/wt', 'test');
    expect(empty['results']).not.toHaveProperty('worktreeWrites');
    expect(empty).not.toHaveProperty('writesNote');
  });
});
