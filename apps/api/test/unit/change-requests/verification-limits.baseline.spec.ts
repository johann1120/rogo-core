// Baseline (_plans/early-lint-and-lint-limits.md, 0.1): the limit each verification command is
// run with, for every caller of the runner, pinned before the limits changed. Phase 1 changed the
// lint cells only, on purpose — lint now gets its own setting, `LINT_MS`, at every caller; every
// other cell is as it was before Phase 1.
//
// The callers: the developer's completion check and a document script (`completion-workspace.ts`),
// `local_verification` managed and required (`agents/system/verify.ts`), the reviewer's
// `run_check` (`core/activities/code-review/run-check.ts`). Each drives the real
// `ChildProcessVerificationRunner`; only its one process launcher (`verification-process.ts`) is
// faked, so what the runner hands each command — its name, argv and `timeoutMs` — is read off the
// fake and nothing is started. Beside the limits: command selection, skips, kept-run reuse,
// cancellation and failure interpretation.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { RepoChecksPassCheck } from '../../../src/change-requests/core/activities/developer/completion-checks.js';
import { interpretVerification } from '../../../src/change-requests/core/domain/verification-policy.js';
import {
  InMemoryKeptChecksStore,
  registerKeptChecksStore,
  resetKeptChecksStore,
} from '../../../src/change-requests/core/ports/KeptChecksStore.port.js';
import type {
  IVerificationRunLease,
  VerificationRunLease,
} from '../../../src/change-requests/core/ports/VerificationRunLease.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import type { RunCheckFacts } from '../../../src/change-requests/core/verification/check-runs.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  ChildProcessVerificationRunner,
  INSTALL_STAMP,
} from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { PlaywrightBrowserProvisioner } from '../../../src/change-requests/infrastructure/git/PlaywrightBrowserProvisioner.js';
import type { VerificationProcessResult } from '../../../src/change-requests/infrastructure/git/verification-process.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { sha256 } from '../../../src/shared/core/domain/content-digest.js';
import {
  registerGitService,
  resetGitService,
} from '../../../src/shared/core/ports/GitService.port.js';
import { checksOn } from '../../_helpers/run-tools.js';

interface Launched {
  name: string;
  file: string;
  args: string[];
  timeoutMs: number;
}

// What the fake launcher saw, and what it answers per command (keyed by its argv as one line).
const launcher = vi.hoisted(() => ({
  launched: [] as { file: string; args: string[]; timeoutMs: number }[],
  answers: new Map<string, Partial<VerificationProcessResult>>(),
  // How long a command takes, by its argv as one line (ms of real time).
  delays: new Map<string, number>(),
}));

vi.mock('../../../src/change-requests/infrastructure/git/verification-process.js', () => ({
  verificationProcess: (
    file: string,
    args: string[],
    options: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<VerificationProcessResult> => {
    options.signal?.throwIfAborted();
    launcher.launched.push({ file, args, timeoutMs: options.timeoutMs });
    const delay = launcher.delays.get([file, ...args].join(' ')) ?? 0;
    return new Promise((resolve) => setTimeout(resolve, delay)).then(() => ({
      stdout: '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      ...launcher.answers.get([file, ...args].join(' ')),
    }));
  },
}));

// The reviewer's and a document script's write guard reads git; here it is a no-op guard.
vi.mock('../../../src/change-requests/infrastructure/git/worktree-write-guard.js', () => ({
  snapshotWorktree: () => Promise.resolve({ fake: true }),
  undoWorktreeWrites: () => Promise.resolve([]),
}));

const DEFAULT_COMMAND_MS = 5 * 60_000; // `review-and-ship.verification.commandTimeoutMs`'s default
const LINT_MS = 3_000_000; // `review-and-ship.verification.lintTimeoutMs`'s default (Phase 1)
const COMPLETION_IO_MS = 300_000; // `harnesses.headless.completion.ioTimeoutMs`'s default
const REQUIRED_MS = 20 * 60_000; // `review-and-ship.verification.requiredScriptTimeoutMs`'s default
const REPO_CHECKS_MS = 7_200_000; // `repoChecksTimeoutMs`'s default, raised in Phase 1 (was 600 000)

const SCRIPTS = { lint: 'eslint .', typecheck: 'tsc --noEmit', test: 'vitest run', smoke: 'x' };

let root: string;
let n = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-verify-limits-'));
  launcher.launched.length = 0;
  launcher.answers.clear();
  launcher.delays.clear();
});

afterEach(async () => {
  vi.restoreAllMocks();
  resetRepositoryService();
  resetVerificationRunner();
  resetKeptChecksStore();
  resetGitService();
  await rm(root, { recursive: true, force: true });
});

// A pnpm worktree: `install` runs unless `installed` (node_modules installed from its lockfile). `playwright` adds the
// worktree's own Playwright CLI a required script needs.
async function worktree(
  opts: { scripts?: Record<string, string> | null; installed?: boolean; playwright?: boolean } = {},
): Promise<string> {
  n++;
  const dir = path.join(root, `wt-${String(n)}`);
  await mkdir(dir, { recursive: true });
  if (opts.scripts !== null)
    await writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'fixture', private: true, scripts: opts.scripts ?? SCRIPTS }),
    );
  await writeFile(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  if (opts.installed === true || opts.playwright === true) {
    await mkdir(path.join(dir, 'node_modules'), { recursive: true });
    // Installed from this lockfile: the stamp a passed install leaves.
    await writeFile(
      path.join(dir, 'node_modules', INSTALL_STAMP),
      sha256('lockfileVersion: 9.0\n'),
    );
  }
  if (opts.playwright === true) {
    const pw = path.join(dir, 'node_modules', '@playwright', 'test');
    await mkdir(pw, { recursive: true });
    await writeFile(path.join(pw, 'package.json'), '{"name":"@playwright/test","main":"cli.js"}');
    await writeFile(path.join(pw, 'cli.js'), '');
  }
  return dir;
}

function withSettings(settings: Record<string, unknown>): void {
  registerRepositoryService({
    findById: () => Promise.resolve({ id: 'repo-1', settings }),
  } as never);
}

// Each launched command by the name the runner reports it under: the argv's script, or `install`.
function launchedByName(): Launched[] {
  return launcher.launched.map((entry) => {
    const [first, second] = entry.args;
    let name = [entry.file, ...entry.args].join(' ');
    if (first === 'install' || first === 'ci') name = 'install';
    else if (first === 'run' && second !== undefined) name = second;
    else if (entry.file === process.execPath && entry.args.includes('install'))
      name = 'browser-install';
    return { name, ...entry };
  });
}

const limits = (): Record<string, number> =>
  Object.fromEntries(launchedByName().map((entry) => [entry.name, entry.timeoutMs]));

const context = (worktreePath: string): AgentContext =>
  ({
    repositoryId: 'repo-1',
    changeRequestId: 'cr-1',
    activityRecordId: 'attempt-1',
    worktreePath,
    phase: null,
  }) as AgentContext;

function fakeLeases(): IVerificationRunLease {
  return {
    acquire: (owner) =>
      Promise.resolve({
        ...owner,
        runId: randomUUID(),
        project: 'rogo-e2e-test',
        portBase: 4100,
        leaseContainerId: 'lease-1',
      } satisfies VerificationRunLease),
    release: () => Promise.resolve(),
    reconcile: () => Promise.resolve(),
  };
}

function managedRunner(): ChildProcessVerificationRunner {
  return new ChildProcessVerificationRunner(undefined, {
    leases: fakeLeases(),
    requiredKeyGaps: () => Promise.resolve({ missing: [], empty: [] }),
    browsers: new PlaywrightBrowserProvisioner(path.join(root, 'browsers')),
    stateRoot: path.join(root, 'state'),
    stack: 'test',
  });
}

// A reviewer's `run_check` (model-step-tools Phase 6): the run's check owner on the real runner.
let checkRun = 0;
function reviewerChecks(worktreePath: string): RunCheckFacts {
  checkRun += 1;
  return checksOn(new ChildProcessVerificationRunner(), {
    worktreePath,
    changeRequestId: 'cr-1',
    activityRecordId: `limits-${String(checkRun)}`,
  });
}

async function runCheck(tool: RunCheckFacts, check: string): Promise<unknown> {
  return await tool.run({ check: check as never }, 60_000);
}

describe('verification limits baseline — what each caller hands each command', () => {
  it('developer completion check: every command, install included, at min(verification.timeoutMs ?? io, io)', async () => {
    withSettings({});
    registerVerificationRunner(new ChildProcessVerificationRunner());
    const workspace = completionWorkspaceFor({
      repositoryId: 'repo-1',
      changeRequestId: 'cr-1',
      worktreePath: await worktree(),
    });
    await workspace.verification(COMPLETION_IO_MS);
    expect(limits()).toEqual({
      install: COMPLETION_IO_MS,
      lint: LINT_MS,
      typecheck: COMPLETION_IO_MS,
      test: COMPLETION_IO_MS,
    });
  });

  it('developer completion check: a lower repository verification.timeoutMs wins, a higher one does not', async () => {
    registerVerificationRunner(new ChildProcessVerificationRunner());
    for (const [configured, expected] of [
      [120_000, 120_000],
      [900_000, COMPLETION_IO_MS],
    ] as const) {
      launcher.launched.length = 0;
      withSettings({ verification: { timeoutMs: configured } });
      const workspace = completionWorkspaceFor({
        repositoryId: 'repo-1',
        changeRequestId: 'cr-1',
        worktreePath: await worktree(),
      });
      await workspace.verification(COMPLETION_IO_MS);
      expect(limits()).toEqual({
        install: expected,
        lint: LINT_MS,
        typecheck: expected,
        test: expected,
      });
    }
  });

  it('developer completion check: with no budget told, the whole repo check is bounded by repoChecksTimeoutMs', async () => {
    expect(await new RepoChecksPassCheck().timeoutMs({})).toBe(REPO_CHECKS_MS);
    expect(
      await new RepoChecksPassCheck().timeoutMs({
        limits: {
          softDeadlineMarginMs: 0,
          maxRejectedSubmits: 1,
          maxFollowUps: 1,
          maxUpstreamRetries: 0,
          repoChecksTimeoutMs: 42_000,
        },
      }),
    ).toBe(42_000);
  });

  it('developer completion check: the bound is the prepared budget — each command at its own limit, the longest once more, the install, a minute — under the ceiling', async () => {
    withSettings({});
    registerVerificationRunner(new ChildProcessVerificationRunner());
    const workspace = completionWorkspaceFor({
      repositoryId: 'repo-1',
      changeRequestId: 'cr-1',
      worktreePath: await worktree(),
    });
    // install 5 min + lint 50 min + typecheck 5 min + test 5 min + the longest once more + 1 min.
    const budget =
      COMPLETION_IO_MS + LINT_MS + COMPLETION_IO_MS + COMPLETION_IO_MS + LINT_MS + 60_000;
    expect(await workspace.verificationBudget?.(COMPLETION_IO_MS)).toBe(budget);
    expect(await new RepoChecksPassCheck().timeoutMs({}, workspace)).toBe(budget);
    // An operator ceiling below it wins.
    const ceiling = {
      softDeadlineMarginMs: 0,
      maxRejectedSubmits: 1,
      maxFollowUps: 1,
      maxUpstreamRetries: 0,
      repoChecksTimeoutMs: 42_000,
    };
    expect(await new RepoChecksPassCheck().timeoutMs({ limits: ceiling }, workspace)).toBe(42_000);
  });

  it('developer completion check: the start check refuses only inside the fixed reserve, never on the budget', async () => {
    withSettings({});
    registerVerificationRunner(new ChildProcessVerificationRunner());
    const tooLate = completionWorkspaceFor({
      repositoryId: 'repo-1',
      changeRequestId: 'cr-1',
      worktreePath: await worktree(),
      deadlineAt: Date.now() + 10_000,
    });
    await expect(tooLate.verification(COMPLETION_IO_MS)).rejects.toThrow(
      'too little of the attempt left to run the repository checks',
    );
    expect(launcher.launched).toEqual([]);
    const inTime = completionWorkspaceFor({
      repositoryId: 'repo-1',
      changeRequestId: 'cr-1',
      worktreePath: await worktree(),
      // Less than the commands' worst case (66 min), more than the reserve: it runs.
      deadlineAt: Date.now() + 30 * 60_000,
    });
    await inTime.verification(COMPLETION_IO_MS);
    expect(launcher.launched.length).toBeGreaterThan(0);
  });

  it("a document script: its own timeoutMs, else the runner's 5 minutes — its install the same", async () => {
    registerVerificationRunner(new ChildProcessVerificationRunner());
    for (const [declared, expected] of [
      [45_000, 45_000],
      [undefined, DEFAULT_COMMAND_MS],
    ] as const) {
      launcher.launched.length = 0;
      withSettings({
        verification: {
          scripts: {
            docs: {
              command: 'pnpm run docs',
              ...(declared !== undefined && { timeoutMs: declared }),
            },
          },
        },
      });
      const workspace = completionWorkspaceFor({
        repositoryId: 'repo-1',
        changeRequestId: 'cr-1',
        worktreePath: await worktree(),
      });
      const run = await workspace.runScript?.('docs');
      expect(run).toMatchObject({ status: 'ran', ok: true });
      expect(limits()).toEqual({ install: expected, docs: expected });
    }
  });

  it("local_verification (managed): every command at the runner's 5 minutes, or verification.timeoutMs", async () => {
    for (const [settings, expected] of [
      [{}, DEFAULT_COMMAND_MS],
      [{ verification: { timeoutMs: 900_000 } }, 900_000],
    ] as const) {
      launcher.launched.length = 0;
      withSettings(settings);
      const result = await verifyHandler(
        context(await worktree()),
        new ChildProcessVerificationRunner(),
      );
      expect(result.outputData).toMatchObject({ decision: 'approved' });
      expect(limits()).toEqual({
        install: expected,
        lint: LINT_MS,
        typecheck: expected,
        test: expected,
      });
    }
  });

  it('local_verification (required): a required script at 20 minutes by default, its own when declared', async () => {
    for (const [declared, expected] of [
      [undefined, REQUIRED_MS],
      [600_000, 600_000],
    ] as const) {
      launcher.launched.length = 0;
      withSettings({
        verification: {
          scripts: {
            smoke: {
              command: 'pnpm run smoke',
              ...(declared !== undefined && { timeoutMs: declared }),
            },
          },
          requiredScripts: ['smoke'],
        },
      });
      await verifyHandler(context(await worktree({ playwright: true })), managedRunner());
      const byName = launchedByName();
      // The browser install has the script's whole budget; the script what is left of it.
      expect(byName.find((entry) => entry.name === 'browser-install')?.timeoutMs).toBe(expected);
      const smoke = byName.find((entry) => entry.name === 'smoke')?.timeoutMs ?? 0;
      expect(smoke).toBeLessThanOrEqual(expected);
      expect(smoke).toBeGreaterThan(expected - 5000);
      // The quick commands beside it keep the managed default.
      expect(
        byName
          .filter((entry) => ['lint', 'typecheck', 'test'].includes(entry.name))
          .map((entry) => [entry.name, entry.timeoutMs]),
      ).toEqual([
        ['lint', LINT_MS],
        ['typecheck', DEFAULT_COMMAND_MS],
        ['test', DEFAULT_COMMAND_MS],
      ]);
    }
  });

  it("the reviewer's run_check: each script at the runner's 5 minutes, and never an install", async () => {
    withSettings({});
    registerVerificationRunner(new ChildProcessVerificationRunner());
    const tool = reviewerChecks(await worktree());
    for (const check of ['lint', 'typecheck', 'test']) await runCheck(tool, check);
    expect(launchedByName().map((entry) => [entry.name, entry.timeoutMs])).toEqual([
      ['lint', LINT_MS],
      ['typecheck', DEFAULT_COMMAND_MS],
      ['test', DEFAULT_COMMAND_MS],
    ]);
  });

  it('the one table: caller × command kind → limit, as of today', async () => {
    // Every row above, in one place: Phase 1 edits its lint cells and nothing else.
    const table: Record<string, Record<string, number>> = {};
    registerVerificationRunner(new ChildProcessVerificationRunner());

    withSettings({
      verification: { scripts: { docs: { command: 'pnpm run docs' } } },
    });
    const workspace = completionWorkspaceFor({
      repositoryId: 'repo-1',
      changeRequestId: 'cr-1',
      worktreePath: await worktree(),
    });
    await workspace.verification(COMPLETION_IO_MS);
    table['completion'] = limits();
    launcher.launched.length = 0;
    await workspace.runScript?.('docs');
    table['document'] = limits();

    launcher.launched.length = 0;
    withSettings({});
    await verifyHandler(context(await worktree()), new ChildProcessVerificationRunner());
    table['managed'] = limits();

    launcher.launched.length = 0;
    const tool = reviewerChecks(await worktree());
    for (const check of ['lint', 'typecheck', 'test']) await runCheck(tool, check);
    table['run_check'] = limits();

    expect(table).toEqual({
      completion: {
        install: COMPLETION_IO_MS,
        lint: LINT_MS,
        typecheck: COMPLETION_IO_MS,
        test: COMPLETION_IO_MS,
      },
      // The fake install leaves no node_modules, so the document script installs again.
      document: { install: DEFAULT_COMMAND_MS, docs: DEFAULT_COMMAND_MS },
      managed: {
        install: DEFAULT_COMMAND_MS,
        lint: LINT_MS,
        typecheck: DEFAULT_COMMAND_MS,
        test: DEFAULT_COMMAND_MS,
      },
      run_check: {
        lint: LINT_MS,
        typecheck: DEFAULT_COMMAND_MS,
        test: DEFAULT_COMMAND_MS,
      },
    });
  });
});

describe('verification baseline — selection, skips, reuse, cancellation, interpretation', () => {
  it('selection: lint, then typecheck (or type-check), then test, whatever order package.json lists them', async () => {
    const runner = new ChildProcessVerificationRunner();
    await runner.verify(
      await worktree({
        installed: true,
        scripts: { test: 'v', 'type-check': 't', build: 'b', lint: 'l' },
      }),
    );
    expect(launchedByName().map((entry) => entry.name)).toEqual(['lint', 'type-check', 'test']);
  });

  it('selection: a named script the repository lacks is a notRun check (`scripts`), and nothing runs for it', async () => {
    const runner = new ChildProcessVerificationRunner();
    const result = await runner.verify(
      await worktree({ installed: true, scripts: { lint: 'l' } }),
      {
        scripts: ['typecheck'],
      },
    );
    expect(result.checks).toEqual([
      expect.objectContaining({
        name: 'typecheck',
        notRun: 'not run: package.json has no "typecheck" script (nor "type-check")',
      }),
    ]);
    expect(launcher.launched).toEqual([]);
  });

  it('skips: no package.json, and a package.json with none of the three scripts', async () => {
    const runner = new ChildProcessVerificationRunner();
    await expect(runner.verify(await worktree({ scripts: null }))).resolves.toEqual({
      packageManager: null,
      checks: [],
      skipped: 'no package.json',
    });
    await expect(
      runner.verify(await worktree({ installed: true, scripts: { build: 'b' } })),
    ).resolves.toMatchObject({ checks: [], skipped: 'no checks detected' });
    expect(launcher.launched).toEqual([]);
  });

  it('kept-run reuse: a passed completion run is kept, and the next on the same tree runs nothing', async () => {
    withSettings({});
    registerVerificationRunner(new ChildProcessVerificationRunner());
    registerKeptChecksStore(new InMemoryKeptChecksStore());
    registerGitService({ snapshotWorkingTree: () => Promise.resolve('tree-1') } as never);
    const workspace = completionWorkspaceFor({
      repositoryId: 'repo-1',
      changeRequestId: 'cr-1',
      worktreePath: await worktree({ installed: true }),
    });
    const first = await workspace.verification(COMPLETION_IO_MS);
    expect(first.reused).toBeUndefined();
    expect(launcher.launched).toHaveLength(3);
    launcher.launched.length = 0;
    const second = await workspace.verification(COMPLETION_IO_MS);
    expect(second.reused?.key).toBe(first.inputFingerprint);
    expect(launcher.launched).toEqual([]);
  });

  it('cancellation: an aborted signal refuses the run before any command starts', async () => {
    const runner = new ChildProcessVerificationRunner();
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(runner.verify(await worktree(), { signal: controller.signal })).rejects.toThrow(
      'cancelled',
    );
    expect(launcher.launched).toEqual([]);
  });

  it('interpretation: a red lint is failed, a timed-out lint unavailable, an install failure stops the run', async () => {
    const runner = new ChildProcessVerificationRunner();
    launcher.answers.set('pnpm run lint', { exitCode: 1, stdout: 'src/a.ts: error' });
    const red = await runner.verify(await worktree({ installed: true }));
    expect(interpretVerification(red)).toMatchObject({
      outcome: 'failed',
      findings: [{ reasonId: 'verification.attribution_unknown', check: { name: 'lint' } }],
    });

    launcher.answers.set('pnpm run lint', { exitCode: -1, timedOut: true });
    const late = await runner.verify(await worktree({ installed: true }));
    expect(interpretVerification(late)).toMatchObject({
      outcome: 'unavailable',
      findings: [{ reasonId: 'verification.timed_out', check: { name: 'lint', timedOut: true } }],
    });

    launcher.launched.length = 0;
    launcher.answers.set('pnpm install --frozen-lockfile', { exitCode: 1, stderr: 'broke' });
    const broken = await runner.verify(await worktree());
    expect(broken.checks.map((check) => check.name)).toEqual(['install']);
    expect(launchedByName().map((entry) => entry.name)).toEqual(['install']);
  });
});

describe('verification limits — what a command logs against its limit (Decided)', () => {
  it("each command's line carries its limit; one past half of it warns, one under does not", async () => {
    const info: { msg: string; fields: Record<string, unknown> }[] = [];
    const warn: { msg: string; fields: Record<string, unknown> }[] = [];
    vi.spyOn(getLogger(), 'info').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      info.push({ msg, fields });
    }) as never);
    vi.spyOn(getLogger(), 'warn').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      warn.push({ msg, fields });
    }) as never);
    launcher.delays.set('pnpm run lint', 80);
    await new ChildProcessVerificationRunner().verify(await worktree({ installed: true }), {
      limits: { installMs: 1000, lintMs: 100, commandMs: 1000, requiredScriptMs: 1000 },
    });
    const finished = info.filter((line) => line.msg === 'verification.command');
    expect(finished.map((line) => [line.fields['name'], line.fields['limitMs']])).toEqual([
      ['lint', 100],
      ['typecheck', 1000],
      ['test', 1000],
    ]);
    expect(finished[0]?.fields['durationMs']).toBeGreaterThanOrEqual(50);
    expect(warn.filter((line) => line.msg === 'verification.command.slow')).toEqual([
      {
        msg: 'verification.command.slow',
        fields: expect.objectContaining({ name: 'lint', limitMs: 100 }) as unknown,
      },
    ]);
  });
});
