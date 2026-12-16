// Baseline (_plans/browser-provisioner-service.md, 0.1 / 2.4): the command sequence the
// verification runner launches, and the Playwright browser root each command sees, on four paths —
// plain checks, browser-smoke, a required script that runs its own install, and a worktree with no
// Playwright. Recorded on `develop` before the browser provisioner; each case keeps that recording
// in `DEVELOP` beside what the runner launches now. The only allowed deltas, fixed before any fix:
//   - one `browser-install` command, only when the provisioner says the browser is `missing`
//     (it now runs before the repository's checks, not only before browser-smoke);
//   - `PLAYWRIGHT_BROWSERS_PATH` on every command.
// `withDeltas` applies exactly those to the develop recording; anything else is a regression.
//
// The real `ChildProcessVerificationRunner` runs with the fake provisioner; only its one launcher
// (`verification-process.ts`) is faked, so each command's argv and browser root are read off the
// fake and nothing starts.
/* eslint-disable security/detect-non-literal-fs-filename -- temp dirs the test itself creates */

import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FakeBrowserProvisioner } from '../../../src/change-requests/core/ports/__fakes__/FakeBrowserProvisioner.js';
import type {
  IVerificationRunLease,
  VerificationRunOwner,
} from '../../../src/change-requests/core/ports/VerificationRunLease.port.js';
import { ChildProcessVerificationRunner } from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import type { VerificationProcessResult } from '../../../src/change-requests/infrastructure/git/verification-process.js';

const launcher = vi.hoisted(() => ({
  launched: [] as { argv: string; browsers: string | undefined }[],
  // Runs as a command is launched, by its argv as one line (an install that brings Playwright).
  hooks: new Map<string, () => unknown>(),
}));

vi.mock('../../../src/change-requests/infrastructure/git/verification-process.js', () => ({
  verificationProcess: (
    file: string,
    args: string[],
    options: { env: NodeJS.ProcessEnv },
  ): Promise<VerificationProcessResult> => {
    const argv = [file, ...args].join(' ');
    launcher.launched.push({ argv, browsers: options.env['PLAYWRIGHT_BROWSERS_PATH'] });
    const answer = launcher.hooks.get(argv)?.();
    return Promise.resolve({
      stdout: '',
      stderr: '',
      exitCode: 0,
      timedOut: false,
      ...(typeof answer === 'object' && answer),
    });
  },
}));

const OWNER: VerificationRunOwner = {
  repositoryId: 'repo-1',
  changeRequestId: 'cr-1',
  activityRecordId: 'attempt-1',
};
const REVISION = '1200';

let root: string;
let worktree: string;
let browsers: string;
let provisioner: FakeBrowserProvisioner;
let saved: string | undefined;

interface Seen {
  argv: string;
  browsers: string | undefined;
}

async function makeWorktree(): Promise<void> {
  await mkdir(path.join(worktree, 'node_modules'), { recursive: true });
  await writeFile(
    path.join(worktree, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { lint: 'eslint .', test: 'vitest run' } }),
  );
  await writeFile(path.join(worktree, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
}

const playwright = () => path.join(worktree, 'node_modules/@playwright/test');
const withPlaywright = () =>
  provisioner.set(worktree, { playwright: playwright(), revision: REVISION });

function runner(): ChildProcessVerificationRunner {
  const leases: IVerificationRunLease = {
    acquire: (owner) => {
      const runId = randomUUID();
      return Promise.resolve({
        ...owner,
        runId,
        project: `rogo-v-${runId.replaceAll('-', '')}`,
        portBase: 40_000,
        leaseContainerId: 'lease-container',
      });
    },
    release: () => Promise.resolve(),
    reconcile: () => Promise.resolve(),
  };
  return new ChildProcessVerificationRunner(undefined, {
    leases,
    requiredKeyGaps: () => Promise.resolve({ missing: [], empty: [] }),
    browsers: provisioner,
    stateRoot: path.join(root, 'state'),
    stack: 'rogo-local',
  });
}

function rootName(at: string | undefined): string | undefined {
  if (at === undefined) return undefined;
  return at === browsers ? '<browsers>' : at;
}

// The argv with the temp paths named, so the recorded sequence reads the same on every box.
const seen = (): Seen[] =>
  launcher.launched.map(({ argv, browsers: at }) => ({
    argv: argv.replaceAll(worktree, '<worktree>'),
    browsers: rootName(at),
  }));

// Develop's browser-smoke install, and the provisioner's (the worktree Playwright's own CLI; the
// fake names it `node`, the adapter `process.execPath` — the argv after the binary is the same).
const DEVELOP_INSTALL = '<node> <worktree>/node_modules/@playwright/test/cli.cjs install chromium';
const INSTALL = 'node <worktree>/node_modules/@playwright/test/cli.js install chromium';
const SMOKE = { name: 'browser-smoke', command: 'bash scripts/smoke.sh', timeoutMs: 10_000 };

// The develop recording with the two allowed deltas, and nothing else: develop's own browser
// install dropped from where it was, one install first when the browser is missing, the root on
// every command.
function withDeltas(develop: Seen[], missing: boolean): Seen[] {
  const rest = develop
    .filter((entry) => entry.argv !== DEVELOP_INSTALL)
    .map((entry) => ({ ...entry, browsers: '<browsers>' }));
  return missing ? [{ argv: INSTALL, browsers: '<browsers>' }, ...rest] : rest;
}

const smoke = (install?: true) =>
  runner().verify(worktree, {
    install: false,
    commands: ['pnpm run lint'],
    runOwner: OWNER,
    requiredScripts: [{ ...SMOKE, ...(install && { install }) }],
  });

beforeEach(async () => {
  saved = process.env['PLAYWRIGHT_BROWSERS_PATH'];
  delete process.env['PLAYWRIGHT_BROWSERS_PATH'];
  root = await realpath(await mkdtemp(path.join(tmpdir(), 'rogo-verify-browser-')));
  worktree = path.join(root, 'worktree');
  browsers = path.join(root, 'browsers');
  provisioner = new FakeBrowserProvisioner(browsers);
  launcher.launched.length = 0;
  launcher.hooks.clear();
  await makeWorktree();
});

afterEach(async () => {
  if (saved !== undefined) process.env['PLAYWRIGHT_BROWSERS_PATH'] = saved;
  await rm(root, { recursive: true, force: true });
});

describe('verification runner browser baseline: develop plus the allowed deltas', () => {
  const PLAIN: Seen[] = [
    { argv: 'pnpm run lint', browsers: undefined },
    { argv: 'pnpm run test', browsers: undefined },
  ];

  it('plain checks, browser missing: one install first, the root on every command', async () => {
    withPlaywright();
    await runner().verify(worktree, { install: false });
    expect(seen()).toEqual(withDeltas(PLAIN, true));
  });

  it('plain checks, browser ready: no browser-install at all', async () => {
    withPlaywright().install(REVISION);
    await runner().verify(worktree, { install: false });
    expect(seen()).toEqual(withDeltas(PLAIN, false));
    expect(seen().some((entry) => entry.argv.includes('install chromium'))).toBe(false);
  });

  const BROWSER_SMOKE: Seen[] = [
    { argv: 'pnpm run lint', browsers: undefined },
    { argv: DEVELOP_INSTALL, browsers: '<browsers>' },
    { argv: 'bash scripts/smoke.sh', browsers: '<browsers>' },
  ];

  it('browser-smoke, browser missing: the one install moves before the checks', async () => {
    withPlaywright();
    await smoke();
    expect(seen()).toEqual(withDeltas(BROWSER_SMOKE, true));
  });

  it('browser-smoke, browser ready: no install', async () => {
    withPlaywright().install(REVISION);
    await smoke();
    expect(seen()).toEqual(withDeltas(BROWSER_SMOKE, false));
  });

  it('a required script that runs its own install, bringing no Playwright: refused as before', async () => {
    await rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
    const result = await smoke(true);
    expect(seen()).toEqual(
      withDeltas(
        [
          { argv: 'pnpm run lint', browsers: undefined },
          { argv: 'pnpm install --frozen-lockfile', browsers: '<browsers>' },
        ],
        false,
      ),
    );
    expect(result.checks.at(-1)?.ok).toBe(false);
  });

  it('a required script whose own install brings Playwright: prepared again, then the script', async () => {
    await rm(path.join(worktree, 'node_modules'), { recursive: true, force: true });
    launcher.hooks.set('pnpm install --frozen-lockfile', withPlaywright);
    const result = await smoke(true);
    expect(seen()).toEqual([
      { argv: 'pnpm run lint', browsers: '<browsers>' },
      { argv: 'pnpm install --frozen-lockfile', browsers: '<browsers>' },
      { argv: INSTALL, browsers: '<browsers>' },
      { argv: 'bash scripts/smoke.sh', browsers: '<browsers>' },
    ]);
    expect(result.checks.at(-1)?.name).toBe('browser-smoke');
  });

  it('a worktree with no Playwright: plain checks as before, browser-smoke refuses', async () => {
    const result = await smoke();
    expect(seen()).toEqual(withDeltas([{ argv: 'pnpm run lint', browsers: undefined }], false));
    expect(result.checks.at(-1)?.ok).toBe(false);
  });

  it('a failed browser install is an environment failure and runs no check', async () => {
    withPlaywright();
    launcher.hooks.set(INSTALL.replace('<worktree>', worktree), () => ({
      exitCode: 1,
      stderr: 'download refused',
    }));
    const result = await runner().verify(worktree, { install: false });
    expect(seen().map((entry) => entry.argv)).toEqual([INSTALL]);
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.environmentFailure).toMatch(/Chromium installation failed/);
  });
});
