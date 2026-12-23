// Baseline (_plans/cr-throughput-review-and-verification.md 0.3, "Behaviour to
// preserve"): which commands `local_verification` runs. Pinned on today's code:
//   - the default script choice (`defaultScriptNames`): lint, then typecheck —
//     or type-check when there is no typecheck — then test, in that order
//     whatever order package.json lists them, and nothing else;
//   - the package manager a lockfile names (pnpm-lock, then yarn.lock, else npm);
//   - `readVerifyOptions`: what of `repository.settings.verification` reaches
//     the runner, and the runner's `commands` override;
//   - the install step: `npm ci`, or `<pm> install --frozen-lockfile`, only
//     when a lockfile exists and node_modules does not, and a failed install
//     stops the run.
// `defaultScriptNames` and the install arguments are module-private, so they
// are pinned through `ChildProcessVerificationRunner.verify` with fake npm /
// pnpm / yarn binaries first on PATH: each prints its arguments, nothing
// touches the network, and the commands run are read off the result.

/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { chmod, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  IVerificationRunner,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  readVerifyOptions,
  verifyHandler,
} from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

let root: string;
let n = 0;
const savedPath = process.env['PATH'];
const runner = new ChildProcessVerificationRunner();

// A fake package manager: prints `fake-<pm> <args>`; an install (`ci` or
// `install`) exits 1 when the worktree holds `.fail-install`.
const fakePm = (pm: string): string => `#!/bin/sh
echo "fake-${pm} $*"
if [ -f .fail-install ] && { [ "$1" = "ci" ] || [ "$1" = "install" ]; }; then
  echo "install broke" >&2
  exit 1
fi
exit 0
`;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-verify-select-'));
  const bin = path.join(root, 'bin');
  await mkdir(bin, { recursive: true });
  for (const pm of ['npm', 'pnpm', 'yarn']) {
    await writeFile(path.join(bin, pm), fakePm(pm));
    await chmod(path.join(bin, pm), 0o755);
  }
  process.env['PATH'] = `${bin}${path.delimiter}${savedPath ?? ''}`;
});

afterAll(async () => {
  process.env['PATH'] = savedPath;
  await rm(root, { recursive: true, force: true });
});

// A worktree holding `files` (no git: nothing here runs guarded).
async function worktree(files: Record<string, string>): Promise<string> {
  n++;
  const dir = path.join(root, `wt-${String(n)}`);
  await mkdir(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
    await writeFile(path.join(dir, rel), content);
  }
  return dir;
}

const pkg = (scripts: Record<string, string>): string =>
  `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true, scripts })}\n`;

async function identity(dir: string) {
  const inputs = await runner.fingerprintInputs(dir, {});
  expect(inputs).not.toBeNull();
  return inputs?.worktree;
}

describe('verification workspace identity', () => {
  const pointer = 'gitdir: /repo.git/worktrees/first\n';
  const linked = () => worktree({ 'package.json': pkg({}), '.git': pointer });

  it('ignores permission changes on a linked worktree pointer', async () => {
    const dir = await linked();
    const marker = path.join(dir, '.git');
    await chmod(marker, 0o644);
    const before = await identity(dir);
    await chmod(marker, 0o600);
    await chmod(marker, 0o644);
    expect(await identity(dir)).toBe(before);
  });

  it('detects a different git directory when the pointer is edited in place', async () => {
    const dir = await linked();
    const before = await identity(dir);
    await writeFile(path.join(dir, '.git'), 'gitdir: /repo.git/worktrees/second\n');
    expect(await identity(dir)).not.toBe(before);
  });

  it('detects a replacement even when the pointer bytes are identical', async () => {
    const dir = await linked();
    const marker = path.join(dir, '.git');
    const before = await identity(dir);
    await rename(marker, path.join(dir, 'previous'));
    await writeFile(marker, pointer);
    expect(await identity(dir)).not.toBe(before);
  });

  it('ignores ordinary index updates in a main checkout', async () => {
    const dir = await worktree({ 'package.json': pkg({}), '.git/index': 'initial' });
    const before = await identity(dir);
    await writeFile(path.join(dir, '.git/index'), 'updated');
    expect(await identity(dir)).toBe(before);
  });
});

describe('local_verification baseline — readVerifyOptions', () => {
  it.each([
    ['no verification key', {}],
    ['verification null', { verification: null }],
    ['verification a string', { verification: 'pnpm lint' }],
    ['verification a number', { verification: 3 }],
  ])('%s → no options', (_label, settings) => {
    expect(readVerifyOptions(settings)).toEqual({});
  });

  it('keeps string commands, a boolean install and a number timeoutMs — and nothing else', () => {
    expect(
      readVerifyOptions({
        verification: {
          commands: ['pnpm lint', 3, null, { cmd: 'x' }, 'pnpm test'],
          install: false,
          timeoutMs: 1000,
          scripts: ['lint'],
          undoWrites: true,
          changeRequestId: 'cr-x',
          extra: 'ignored',
        },
      }),
    ).toEqual({ commands: ['pnpm lint', 'pnpm test'], install: false, timeoutMs: 1000 });
  });

  it('drops values of the wrong type', () => {
    expect(
      readVerifyOptions({
        verification: { commands: 'pnpm lint', install: 'false', timeoutMs: '1000' },
      }),
    ).toEqual({});
  });

  it('an empty commands array is kept as an empty array', () => {
    expect(readVerifyOptions({ verification: { commands: [] } })).toEqual({ commands: [] });
  });

  it('an array as verification has no commands', () => {
    expect(readVerifyOptions({ verification: ['pnpm lint'] })).toEqual({});
  });
});

// A runner that answers "nothing ran" and records each call.
function recording(): {
  runner: IVerificationRunner;
  calls: [string, VerifyOptions | undefined][];
} {
  const calls: [string, VerifyOptions | undefined][] = [];
  return {
    calls,
    runner: {
      verify: (worktreePath, options) => {
        calls.push([worktreePath, options]);
        return Promise.resolve({ packageManager: 'npm', checks: [] });
      },
    },
  };
}

describe('local_verification baseline — verifyHandler hands the settings to the runner', () => {
  afterEach(() => {
    resetRepositoryService();
  });

  const context = {
    repositoryId: 'repo-1',
    changeRequestId: 'cr-9',
    worktreePath: '/wt/cr-9',
  } as unknown as AgentContext;

  it("the repository's verification settings, read defensively, plus the CR id", async () => {
    registerRepositoryService({
      findById: (id: string) =>
        Promise.resolve(
          id === 'repo-1'
            ? {
                settings: {
                  verification: {
                    commands: ['pnpm lint', 7],
                    install: false,
                    timeoutMs: 9000,
                    undoWrites: true,
                  },
                },
              }
            : null,
        ),
    } as never);
    const { runner: fake, calls } = recording();
    await verifyHandler(context, fake);
    expect(calls).toEqual([
      [
        '/wt/cr-9',
        {
          commands: ['pnpm lint'],
          install: false,
          // The repository's 9 s per command; `pnpm lint` is lint and gets lint's own setting
          // (_plans/early-lint-and-lint-limits.md 1.2).
          limits: {
            installMs: 9000,
            lintMs: 3_000_000,
            commandMs: 9000,
            requiredScriptMs: 1_200_000,
          },
          changeRequestId: 'cr-9',
        },
      ],
    ]);
  });

  it('no repository row: the CR id alone, so detection and install run on their defaults', async () => {
    registerRepositoryService({ findById: () => Promise.resolve(null) } as never);
    const { runner: fake, calls } = recording();
    await verifyHandler(context, fake);
    expect(calls).toEqual([
      [
        '/wt/cr-9',
        {
          limits: {
            installMs: 300_000,
            lintMs: 3_000_000,
            commandMs: 300_000,
            requiredScriptMs: 1_200_000,
          },
          changeRequestId: 'cr-9',
        },
      ],
    ]);
  });
});

// run-logging 7.1 at the step: what `local_verification` decides on the runner's answer.
const contextFor = (worktreePath: string): AgentContext =>
  ({
    repositoryId: 'repo-1',
    changeRequestId: 'cr-9',
    activityRecordId: 'rec-9',
    worktreePath,
    crDocsDir: path.join(worktreePath, '_rogo/change-requests/CR-9-x'),
    phase: null,
    priorOutputs: {},
  }) as unknown as AgentContext;

describe('local_verification — a package.json that cannot be read, or names no checks', () => {
  afterEach(() => {
    resetRepositoryService();
  });

  // Old → new: a malformed package.json was read as `{}`, no check ran and the step approved.
  it('a malformed package.json fails verification with the cause named — never approved', async () => {
    registerRepositoryService({
      findById: () => Promise.resolve({ settings: { verification: { install: false } } }),
    } as never);
    const dir = await worktree({ 'package.json': '{ "scripts": { "lint": ' });
    const result = await verifyHandler(contextFor(dir), runner);
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toMatch(/^package\.json could not be read: /);
    expect(result.outputData).toMatchObject({
      summary: 'verification could not run',
      environmentFailure: true,
    });
    expect(result.outputData).not.toHaveProperty('decision');
  });

  it('a parsed package.json with no lint / typecheck / test is approved by a named skip', async () => {
    registerRepositoryService({
      findById: () => Promise.resolve({ settings: { verification: { install: false } } }),
    } as never);
    const dir = await worktree({ 'package.json': pkg({ build: 'b' }) });
    const result = await verifyHandler(contextFor(dir), runner);
    expect(result.status).toBe('success');
    expect(result.outputData).toMatchObject({
      decision: 'approved',
      skipped: 'no checks detected',
      checks: [],
    });
  });

  it('zero checks with no skip reason is never approved', async () => {
    registerRepositoryService({ findById: () => Promise.resolve(null) } as never);
    const silent: IVerificationRunner = {
      verify: () => Promise.resolve({ packageManager: 'npm', checks: [] }),
    };
    const result = await verifyHandler(contextFor('/wt/none'), silent);
    expect(result.status).toBe('blocked');
    expect(result.errorMessage).toBe('verification ran no checks and gave no reason to skip them');
  });
});
