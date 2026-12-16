/* eslint-disable security/detect-non-literal-fs-filename -- test-owned temporary repositories. */
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { simpleGit } from 'simple-git';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import type {
  IVerificationRunLease,
  VerificationRunLease,
  VerificationRunOwner,
} from '../../../src/change-requests/core/ports/VerificationRunLease.port.js';
import {
  registerVerificationRunner,
  resetVerificationRunner,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { completionWorkspaceFor } from '../../../src/change-requests/infrastructure/agents/execution/completion-workspace.js';
import { verifyHandler } from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  ChildProcessVerificationRunner,
  type ManagedVerificationOptions,
} from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { PlaywrightBrowserProvisioner } from '../../../src/change-requests/infrastructure/git/PlaywrightBrowserProvisioner.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';

const OWNER = { repositoryId: 'repo-1', changeRequestId: 'cr-1', activityRecordId: 'attempt-1' };
let root: string;
let worktree: string;
let managed: ManagedVerificationOptions;
let runner: ChildProcessVerificationRunner;
const releases: {
  lease: VerificationRunLease;
  files: string[];
  observed: Record<string, unknown> | null;
  env: string;
  mode: number;
}[] = [];
let acquire: Mock<IVerificationRunLease['acquire']>;
let release: Mock<IVerificationRunLease['release']>;
const command = (): string => `${process.execPath} ${path.join(worktree, 'browser.mjs')}`;
const verify = (over: { timeoutMs?: number; signal?: AbortSignal; commands?: string[] } = {}) =>
  runner.verify(worktree, {
    install: false,
    changeRequestId: OWNER.changeRequestId,
    runOwner: OWNER,
    requiredScripts: [
      { name: 'browser-smoke', command: command(), timeoutMs: over.timeoutMs ?? 10_000 },
    ],
    ...(over.signal !== undefined && { signal: over.signal }),
    ...(over.commands !== undefined && { commands: over.commands }),
  });
const OBSERVE = `import fs from 'node:fs';
const names=['ROGO_E2E_PROJECT','ROGO_E2E_PORT_BASE','ROGO_E2E_STATE_DIR','ROGO_E2E_CLIENT_HOST','ROGO_E2E_MANAGED','ROGO_E2E_CHECKS_ENV_FILE','ROGO_E2E_RUN_ID','ROGO_E2E_REPOSITORY_ID','ROGO_E2E_CR_ID','ROGO_E2E_ACTIVITY_RECORD_ID','ROGO_E2E_STACK','PLAYWRIGHT_BROWSERS_PATH'];
fs.writeFileSync(process.env.ROGO_E2E_STATE_DIR+'/observed.json',JSON.stringify(Object.fromEntries(names.map(n=>[n,process.env[n]]))));
console.log('BROWSER_OK');`;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-managed-verify-'));
  worktree = path.join(root, 'worktree');
  await mkdir(path.join(worktree, 'node_modules/@playwright/test'), { recursive: true });
  await writeFile(
    path.join(worktree, 'package.json'),
    JSON.stringify({ name: 'fixture', scripts: { test: `${process.execPath} base.mjs` } }),
  );
  await writeFile(path.join(worktree, 'base.mjs'), "console.log('BASE_OK');\n");
  await writeFile(path.join(worktree, '.gitignore'), '.env\nnode_modules/\n');
  await simpleGit(worktree).init();
  await writeFile(
    path.join(worktree, 'node_modules/@playwright/test/package.json'),
    JSON.stringify({
      name: '@playwright/test',
      version: 'fixture',
      exports: { './cli': './cli.cjs' },
    }),
  );
  await writeFile(
    path.join(worktree, 'node_modules/@playwright/test/cli.cjs'),
    "require('node:fs').writeFileSync(process.env.PLAYWRIGHT_BROWSERS_PATH+'/preflight.json',JSON.stringify({args:process.argv.slice(2),cache:process.env.PLAYWRIGHT_BROWSERS_PATH,cli:__filename}));\n",
  );
  await writeFile(path.join(worktree, 'browser.mjs'), OBSERVE);
  await writeFile(path.join(root, 'checks.env'), 'PRIVATE_TOKEN=private-secret-token\n');
  releases.length = 0;
  acquire = vi.fn((owner: VerificationRunOwner) => {
    const runId = randomUUID();
    return Promise.resolve({
      ...owner,
      runId,
      project: `rogo-v-${runId.replaceAll('-', '')}`,
      portBase: 40_000,
      leaseContainerId: 'lease-container',
    });
  });
  release = vi.fn(async (lease: VerificationRunLease) => {
    const dir = path.join(root, 'state', lease.runId);
    const files = await readdir(dir).catch(() => []);
    const env = await readFile(path.join(dir, 'checks.env'), 'utf8').catch(() => '');
    const observed = await readFile(path.join(dir, 'observed.json'), 'utf8')
      .then((raw) => JSON.parse(raw) as Record<string, unknown>)
      .catch(() => null);
    const mode = await stat(path.join(dir, 'checks.env'))
      .then((file) => file.mode & 0o777)
      .catch(() => 0);
    releases.push({ lease, files, observed, env, mode });
    // The production lease adapter removes owned state before releasing its claim.
    await rm(dir, { recursive: true, force: true });
  });
  managed = {
    stack: 'rogo-local',
    stateRoot: path.join(root, 'state'),
    browsers: new PlaywrightBrowserProvisioner(path.join(root, 'browser-cache')),
    requiredKeyGaps: vi.fn(() => Promise.resolve({ missing: [], empty: [] })),
    leases: {
      acquire,
      release,
      reconcile: vi.fn(() => Promise.resolve()),
    },
  };
  runner = new ChildProcessVerificationRunner(
    () => Promise.resolve({ file: path.join(root, 'checks.env'), envPath: '.env', maskKeys: [] }),
    managed,
  );
});
afterEach(async () => {
  vi.useRealTimers();
  resetVerificationRunner();
  resetRepositoryService();
  await rm(root, { recursive: true, force: true });
});

describe('managed required browser verification', () => {
  it('runs ordinary checks then the mandatory browser command with owned isolation, worktree Playwright and an external secret file', async () => {
    const result = await verify();
    expect(result.checks.map((check) => [check.name, check.ok])).toEqual([
      ['test', true],
      ['browser-smoke', true],
    ]);
    const release = releases[0];
    expect(release?.files).toEqual(expect.arrayContaining(['checks.env', 'observed.json']));
    // The browser is prepared once, before the repository's checks, by the worktree's own CLI into
    // the provisioner's root (_plans/browser-provisioner-service.md 2.1).
    const browserRoot = path.join(root, 'browser-cache');
    expect(JSON.parse(await readFile(path.join(browserRoot, 'preflight.json'), 'utf8'))).toEqual({
      args: ['install', 'chromium'],
      cache: browserRoot,
      cli: await realpath(path.join(worktree, 'node_modules/@playwright/test/cli.cjs')),
    });
    expect(release?.env).toBe('PRIVATE_TOKEN=private-secret-token\n');
    expect(release?.mode).toBe(0o600);
    expect(release?.observed).toMatchObject({
      ROGO_E2E_PROJECT: release?.lease.project,
      ROGO_E2E_PORT_BASE: '40000',
      ROGO_E2E_CLIENT_HOST: 'host.docker.internal',
      ROGO_E2E_MANAGED: '1',
      ROGO_E2E_RUN_ID: release?.lease.runId,
      ROGO_E2E_REPOSITORY_ID: 'repo-1',
      ROGO_E2E_CR_ID: 'cr-1',
      ROGO_E2E_ACTIVITY_RECORD_ID: 'attempt-1',
      ROGO_E2E_STACK: 'rogo-local',
      PLAYWRIGHT_BROWSERS_PATH: path.join(root, 'browser-cache'),
    });
    expect(String(release?.observed?.['ROGO_E2E_STATE_DIR'])).toBe(
      path.join(await realpath(managed.stateRoot), release?.lease.runId ?? ''),
    );
    expect(String(release?.observed?.['ROGO_E2E_STATE_DIR'])).not.toContain(worktree);
    expect(await readdir(managed.stateRoot)).toEqual([]);
    expect(await simpleGit(worktree).status()).not.toHaveProperty(
      'files',
      expect.arrayContaining([expect.objectContaining({ path: '.env' })]),
    );
  });

  it('replaces an explicit mandatory command with the managed execution once', async () => {
    const result = await verify({ commands: [command()] });
    expect(result.checks).toHaveLength(1);
    expect(result.checks[0]?.ok).toBe(true);
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('completion never executes configured mandatory commands unmanaged, while the phase validator still runs them in isolation', async () => {
    const normal = `${process.execPath} ${path.join(worktree, 'base.mjs')}`;
    const settings = {
      verification: {
        install: false,
        commands: [command(), normal],
        scripts: { 'browser-smoke': { command: command() } },
        requiredScripts: ['browser-smoke'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    registerVerificationRunner(runner);
    const ctx = {
      repositoryId: OWNER.repositoryId,
      changeRequestId: OWNER.changeRequestId,
      activityRecordId: OWNER.activityRecordId,
      worktreePath: worktree,
    };
    const completion = await completionWorkspaceFor(ctx).verification(1000);
    expect(completion.checks.map((check) => check.command)).toEqual([normal]);
    expect(acquire).not.toHaveBeenCalled();
    const phase = await verifyHandler(ctx as AgentContext, runner);
    expect(phase.status).toBe('success');
    expect(phase.outputData).toMatchObject({ decision: 'approved' });
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('executes an optional document alias of a mandatory command exactly once with managed isolation', async () => {
    const alias = `${process.execPath}    ${path.join(worktree, 'browser.mjs')}`;
    const settings = {
      verification: {
        install: false,
        scripts: {
          'browser-smoke': { command: command() },
          'smoke-e2e': { command: alias, timeoutMs: 10_000 },
        },
        requiredScripts: ['browser-smoke'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    registerVerificationRunner(runner);
    const result = await completionWorkspaceFor({ ...OWNER, worktreePath: worktree }).runScript?.(
      'smoke-e2e',
    );
    expect(result).toMatchObject({ status: 'ran', ok: true, command: command() });
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(releases).toHaveLength(1);
  });

  it('completion retains ordinary default checks after its only explicit command is excluded', async () => {
    const settings = {
      verification: {
        install: false,
        commands: [command()],
        scripts: { 'browser-smoke': { command: command() } },
        requiredScripts: ['browser-smoke'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    registerVerificationRunner(runner);
    const result = await completionWorkspaceFor({ ...OWNER, worktreePath: worktree }).verification(
      1000,
    );
    expect(result.checks.map((check) => check.name)).toEqual(['test']);
    expect(acquire).not.toHaveBeenCalled();
  });

  it('completion also excludes a fallback default test that is itself the activated mandatory command', async () => {
    const result = await runner.verify(worktree, {
      install: false,
      commands: [],
      excludeCommands: ['npm run test'],
    });
    expect(result.checks).toEqual([]);
  });

  it('does not skip mandatory commands when package.json was removed', async () => {
    await rm(path.join(worktree, 'package.json'));
    const result = await verify();
    expect(result.skipped).toBeUndefined();
    expect(result.checks[0]).toMatchObject({
      ok: false,
      notRun: 'required verification cannot run: no package.json',
    });
    expect(acquire).not.toHaveBeenCalled();
  });

  it('does not pass when managed execution or its owning attempt is absent', async () => {
    const plain = await new ChildProcessVerificationRunner().verify(worktree, {
      install: false,
      requiredScripts: [{ name: 'browser-smoke', command: command() }],
    });
    expect(plain.checks.at(-1)).toMatchObject({
      ok: false,
      environmentFailure: expect.stringContaining('not configured'),
    });
  });

  it('releases the lease even when worktree Playwright is unavailable', async () => {
    await rm(path.join(worktree, 'node_modules'), { recursive: true });
    const result = await verify();
    expect(result.checks.at(-1)).toMatchObject({
      ok: false,
      environmentFailure: expect.stringContaining('Playwright CLI'),
    });
    expect(release).toHaveBeenCalledTimes(1);
    expect(await readdir(managed.stateRoot)).toEqual([]);
  });

  it('does not use an ancestor checkout Playwright installation when this worktree lacks one', async () => {
    await rm(path.join(worktree, 'node_modules'), { recursive: true });
    const parentPackage = path.join(root, 'node_modules/@playwright/test');
    await mkdir(parentPackage, { recursive: true });
    await writeFile(
      path.join(parentPackage, 'package.json'),
      JSON.stringify({ exports: { './cli': './cli.cjs' } }),
    );
    await writeFile(path.join(parentPackage, 'cli.cjs'), 'process.exit(0);\n');
    expect((await verify()).checks.at(-1)?.environmentFailure).toContain('worktree Playwright CLI');
  });

  it('concurrent verification runs keep their state and project identities separate', async () => {
    const results = await Promise.all([verify(), verify()]);
    expect(results.every((result) => result.checks.every((check) => check.ok))).toBe(true);
    expect(new Set(releases.map((entry) => entry.lease.project)).size).toBe(2);
    expect(new Set(releases.map((entry) => entry.observed?.['ROGO_E2E_STATE_DIR'])).size).toBe(2);
    expect(await readdir(managed.stateRoot)).toEqual([]);
  });

  it('reports Chromium preflight failure as an environment failure before any check or lease', async () => {
    await writeFile(
      path.join(worktree, 'node_modules/@playwright/test/cli.cjs'),
      "console.error('Chromium dependencies unavailable');process.exit(1);\n",
    );
    const result = await verify();
    expect(result.checks.at(-1)).toMatchObject({
      ok: false,
      environmentFailure: expect.stringContaining('Chromium installation failed'),
    });
    expect(result.checks.map((check) => check.name)).toEqual(['browser-install']);
    expect(acquire).not.toHaveBeenCalled();
  });

  it.each([
    {
      diagnostics:
        'Invalid environment configuration:\n  AUTH0_ISSUER: Invalid input: expected string, received undefined\nROGO_E2E_BOOT_FAILED',
      missing: ['AUTH0_ISSUER'],
      environment: true,
    },
    {
      diagnostics:
        'Invalid environment configuration:\n  AUTH0_ISSUER: Invalid input: expected string, received undefined\nROGO_E2E_BOOT_FAILED',
      missing: [],
      environment: false,
    },
    {
      diagnostics:
        'Invalid environment configuration:\n  OTHER_AUTH0_ISSUER: Invalid input: expected string, received undefined\nROGO_E2E_BOOT_FAILED',
      missing: ['AUTH0_ISSUER'],
      environment: false,
    },
    {
      diagnostics:
        '[e2e-1] api-1 | Invalid environment configuration:\n[e2e-1] api-1 |   AUTH0_ISSUER: Invalid input: expected string, received undefined\n[e2e-1] ROGO_E2E_BOOT_FAILED',
      missing: ['AUTH0_ISSUER'],
      environment: true,
    },
    {
      diagnostics:
        'Invalid environment configuration\n  ROGO_RIG_CHECK: expected non-empty string\nROGO_E2E_BOOT_FAILED',
      missing: ['ROGO_RIG_CHECK'],
      environment: true,
    },
    { diagnostics: 'ROGO_E2E_BOOT_FAILED', missing: ['AUTH0_ISSUER'], environment: false },
    {
      diagnostics:
        'Invalid environment configuration:\n  OTHER_KEY: Invalid input: expected string, received undefined\nROGO_E2E_BOOT_FAILED',
      missing: ['AUTH0_ISSUER'],
      environment: false,
    },
    {
      diagnostics: 'Error: code import failed\nROGO_E2E_BOOT_FAILED',
      missing: ['AUTH0_ISSUER'],
      environment: false,
    },
  ])('boot classification requires matching trusted key evidence: $environment, $diagnostics', async ({
    diagnostics,
    missing,
    environment,
  }) => {
    vi.mocked(managed.requiredKeyGaps).mockResolvedValue({ missing, empty: [] });
    await writeFile(
      path.join(worktree, 'browser.mjs'),
      `console.error(${JSON.stringify(diagnostics)});process.exit(1);`,
    );
    const result = await verify();
    const check = result.checks.at(-1);
    expect(check?.ok).toBe(false);
    expect(check?.environmentFailure !== undefined).toBe(environment);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('refreshes the paired file, process environment and secret mask after a key rotation during ordinary checks', async () => {
    await writeFile(
      path.join(worktree, 'base.mjs'),
      String.raw`import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(path.join(root, 'checks.env'))},'PRIVATE_TOKEN=rotated-secret-token\n');`,
    );
    await writeFile(path.join(worktree, 'browser.mjs'), 'console.log(process.env.PRIVATE_TOKEN);');
    const result = await verify();
    expect(result.checks.at(-1)?.outputTail).toBe('***\n');
    expect(releases[0]?.env).toBe('PRIVATE_TOKEN=rotated-secret-token\n');
    expect(JSON.stringify(result)).not.toContain('rotated-secret-token');
    expect(await readFile(path.join(worktree, '.env'), 'utf8')).toBe(
      'PRIVATE_TOKEN=rotated-secret-token\n',
    );
  });

  it('masks secret output and trusts a matching empty key', async () => {
    vi.mocked(managed.requiredKeyGaps).mockResolvedValue({ missing: [], empty: ['AUTH0_ISSUER'] });
    await writeFile(
      path.join(worktree, 'browser.mjs'),
      String.raw`console.error('private-secret-token\nInvalid environment configuration:\n  AUTH0_ISSUER: Invalid input\nROGO_E2E_BOOT_FAILED');process.exit(1);`,
    );
    const result = await verify();
    expect(result.checks.at(-1)?.outputTail).toContain('***');
    expect(JSON.stringify(result)).not.toContain('private-secret-token');
    expect(result.checks.at(-1)?.environmentFailure).toContain('AUTH0_ISSUER');
  });

  it('refuses a state root symlink into the governed repository before copying secrets', async () => {
    await mkdir(path.join(worktree, 'state-in-repo'));
    await symlink(path.join(worktree, 'state-in-repo'), managed.stateRoot);
    const result = await verify();
    expect(result.checks.at(-1)?.environmentFailure).toContain('outside the governed worktree');
    expect(await readdir(path.join(worktree, 'state-in-repo'))).toEqual([]);
  });

  it('keeps a failed cleanup from passing and retains external state for recovery', async () => {
    vi.mocked(release).mockRejectedValue(new Error('daemon unavailable'));
    const result = await verify();
    expect(result.checks.at(-1)).toMatchObject({
      ok: false,
      environmentFailure: expect.stringContaining('could not be cleaned'),
    });
    expect(await readdir(managed.stateRoot)).toHaveLength(1);
  });

  it('bounds cleanup to sixty seconds and preserves the owned state on expiry', async () => {
    let cleanupEntered!: () => void;
    const ready = new Promise<void>((resolve) => {
      cleanupEntered = resolve;
    });
    let finishRelease!: () => void;
    const stuckRelease = new Promise<void>((resolve) => {
      finishRelease = resolve;
    });
    release.mockImplementation(() => {
      // Keep subprocess startup on the real clock. The cleanup bound starts immediately
      // after this call returns, so only that timer belongs to the simulated clock.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      cleanupEntered();
      return stuckRelease;
    });
    const controller = new AbortController();
    const startupError = new Error('verification never reached cleanup');
    const startupGuard = setTimeout(() => {
      controller.abort(startupError);
    }, 10_000);
    const running = verify({ signal: controller.signal });
    let completed = false;
    const settled = running
      .finally(() => {
        completed = true;
      })
      .catch(() => null);
    try {
      await Promise.race([
        ready,
        running.then(() => {
          throw startupError;
        }),
      ]);
      expect(controller.signal.aborted).toBe(false);
      expect(release).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(59_999);
      expect(completed).toBe(false);
      expect(await readdir(managed.stateRoot)).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      const result = await running;
      expect(result.checks.at(-1)).toMatchObject({
        ok: false,
        environmentFailure: expect.stringContaining('could not be cleaned'),
      });
      expect(await readdir(managed.stateRoot)).toHaveLength(1);
    } finally {
      finishRelease();
      vi.useRealTimers();
      clearTimeout(startupGuard);
      controller.abort(startupError);
      await settled;
    }
  });

  it('kills a timed out browser command and releases its lease', async () => {
    await writeFile(path.join(worktree, 'browser.mjs'), 'setInterval(()=>{},1000);\n');
    const result = await verify({ timeoutMs: 250 });
    expect(result.checks.at(-1)).toMatchObject({ ok: false, timedOut: true });
    expect(release).toHaveBeenCalledTimes(1);
    expect(await readdir(managed.stateRoot)).toEqual([]);
  });

  it('cancels the running command, releases the lease, then propagates the cancellation', async () => {
    const started = path.join(root, 'started');
    await writeFile(
      path.join(worktree, 'browser.mjs'),
      `import fs from 'node:fs';fs.writeFileSync(${JSON.stringify(started)},'yes');setInterval(()=>{},1000);`,
    );
    const controller = new AbortController();
    const cancelled = new Error('operator cancelled verification');
    const promise = verify({ signal: controller.signal });
    const rejection = expect(promise).rejects.toBe(cancelled);
    // The child node process can take well over vitest's 1 s default to start on a loaded
    // gate box (every stage runs side by side); the command's own timeout is 10 s.
    await vi.waitFor(
      async () => {
        expect(await readFile(started, 'utf8')).toBe('yes');
      },
      { timeout: 8000, interval: 50 },
    );
    controller.abort(cancelled);
    await rejection;
    expect(release).toHaveBeenCalledTimes(1);
    expect(await readdir(managed.stateRoot)).toEqual([]);
  });
});

const WRITE_REPORT = `import fs from 'node:fs';
import path from 'node:path';
const root=process.cwd();
const report={config:{rootDir:path.join(root,'web/tests'),projects:[{id:'chromium',name:'chromium',testDir:path.join(root,'web/tests'),testMatch:['**/*.spec.ts']}]},errors:[],stats:{startTime:new Date().toISOString(),duration:1,expected:1,unexpected:0,flaky:0,skipped:0},suites:[{title:'file',specs:[{id:'smoke',title:'case',file:'smoke.spec.ts',tests:[{projectId:'chromium',projectName:'chromium',expectedStatus:'passed',status:'expected',results:[{status:'passed',workerIndex:0,retry:0}]}]}]}]};
fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE,JSON.stringify(report));
fs.writeFileSync(process.env.ROGO_E2E_STATE_DIR+'/report-ready','ready');
`;
async function trustedBrowserFixture(): Promise<void> {
  await mkdir(path.join(worktree, 'web/tests'), { recursive: true });
  await writeFile(path.join(worktree, 'web/tests/smoke.spec.ts'), 'original');
  const git = simpleGit(worktree);
  await git.addConfig('user.name', 'Verification fixture');
  await git.addConfig('user.email', 'verification@example.test');
  await git.add('.');
  await git.commit('fixture base');
  const base = await git.revparse(['HEAD']);
  runner = new ChildProcessVerificationRunner(undefined, managed, () => Promise.resolve(base));
  await writeFile(path.join(worktree, 'web/tests/smoke.spec.ts'), 'changed');
  await writeFile(path.join(worktree, 'web/tests/watch.flow.spec.ts'), 'untracked flow');
  await writeFile(path.join(worktree, 'browser.mjs'), WRITE_REPORT);
}

describe('managed browser report ownership and propagation', () => {
  it('retains fresh report facts before cleanup and names unexecuted touched flow specs', async () => {
    await trustedBrowserFixture();
    const result = await verify();
    const report = result.checks.find((check) => check.name === 'browser-smoke')?.browserReport;
    expect(report).toMatchObject({
      status: 'available',
      runId: releases[0]?.lease.runId,
      touchedNotRun: ['web/tests/watch.flow.spec.ts'],
      specs: [{ file: 'web/tests/smoke.spec.ts', executed: 1 }],
    });
    expect(await readdir(managed.stateRoot)).toEqual([]);
    expect(result.checks.every((check) => check.environmentFailure === undefined)).toBe(true);
  });
  it('keeps a valid report for a nonzero command without classifying report errors as environment failure', async () => {
    await trustedBrowserFixture();
    await writeFile(path.join(worktree, 'browser.mjs'), `${WRITE_REPORT}\nprocess.exitCode=1;`);
    const check = (await verify()).checks.find((entry) => entry.name === 'browser-smoke');
    expect(check).toMatchObject({ ok: false, exitCode: 1, browserReport: { status: 'available' } });
    expect(check?.environmentFailure).toBeUndefined();
  });
  it('reports generic missing reporter configuration explicitly without changing command success', async () => {
    await trustedBrowserFixture();
    await writeFile(path.join(worktree, 'browser.mjs'), 'console.log("no reporter");');
    const check = (await verify()).checks.find((entry) => entry.name === 'browser-smoke');
    expect(check).toMatchObject({
      ok: true,
      browserReport: { status: 'unavailable', reason: expect.stringContaining('Configure') },
    });
    expect(check?.environmentFailure).toBeUndefined();
  });
  it.each([
    'stale',
    'symlink',
    'malformed',
  ] as const)('refuses %s reports without environmental parking', async (kind) => {
    await trustedBrowserFixture();
    // Test cases above fix the key to this three-member literal union.
    // eslint-disable-next-line security/detect-object-injection
    const corrupt = {
      stale: 'fs.utimesSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE,new Date(0),new Date(0));',
      symlink:
        "fs.renameSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE,process.env.PLAYWRIGHT_JSON_OUTPUT_FILE+'.foreign');fs.symlinkSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE+'.foreign',process.env.PLAYWRIGHT_JSON_OUTPUT_FILE);",
      malformed:
        "fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE,'{}');process.exitCode=1;",
    }[kind];
    await writeFile(path.join(worktree, 'browser.mjs'), `${WRITE_REPORT}\n${corrupt}`);
    const check = (await verify()).checks.find((entry) => entry.name === 'browser-smoke');
    expect(check?.browserReport?.status).toBe('unavailable');
    expect(check?.environmentFailure).toBeUndefined();
  });
  it('retains valid aborted report on the original cancellation Error before cleanup', async () => {
    await trustedBrowserFixture();
    await writeFile(
      path.join(worktree, 'browser.mjs'),
      `${WRITE_REPORT}\nsetInterval(()=>{},1000);`,
    );
    const controller = new AbortController();
    const cancelled = new Error('cancel report run');
    const pending = verify({ signal: controller.signal, timeoutMs: 15_000 });
    const settled = pending.catch(() => null);
    try {
      await vi.waitFor(
        async () => {
          const acquired: VerificationRunLease | undefined = await acquire.mock.results[0]?.value;
          expect(acquired).toBeDefined();
          await stat(path.join(managed.stateRoot, acquired?.runId ?? '', 'report-ready'));
        },
        { timeout: 10_000 },
      );
      controller.abort(cancelled);
      await expect(pending).rejects.toBe(cancelled);
      expect(cancelled).toHaveProperty('browserReport.status', 'available');
      expect(await readdir(managed.stateRoot)).toEqual([]);
    } finally {
      controller.abort(cancelled);
      await settled;
    }
  });
  it('keeps passed browser execution evidence in a failed lint result and its completion ScriptRun', async () => {
    await trustedBrowserFixture();
    const lint = `${process.execPath} ${path.join(worktree, 'lint.mjs')}`;
    await writeFile(path.join(worktree, 'lint.mjs'), 'process.exitCode=1;');
    const settings = {
      verification: {
        install: false,
        commands: [lint, command()],
        scripts: { browser: { command: command() } },
        requiredScripts: ['browser'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    registerVerificationRunner(runner);
    const context = { ...OWNER, worktreePath: worktree };
    const phase = await verifyHandler(context as AgentContext, runner);
    expect(phase.outputData).toMatchObject({
      decision: 'rejected',
      comments: expect.stringContaining('NOT RUN: "web/tests/watch.flow.spec.ts"'),
    });
    if (phase.outputData?.shape !== 'system_result') throw new Error('Expected system result');
    const { comments } = phase.outputData;
    expect(String(comments)).toContain('"web/tests/smoke.spec.ts"');
    const script = await completionWorkspaceFor(context).runScript?.('browser');
    expect(script).toMatchObject({
      status: 'ran',
      ok: true,
      browserReport: { status: 'available', touchedNotRun: ['web/tests/watch.flow.spec.ts'] },
    });
  });
  it('keeps valid report facts when owned resource cleanup fails', async () => {
    await trustedBrowserFixture();
    release.mockRejectedValue(new Error('fixture cleanup failed'));
    const check = (await verify()).checks.find((entry) => entry.name === 'browser-smoke');
    expect(check).toMatchObject({
      ok: false,
      environmentFailure: expect.stringContaining('could not be cleaned'),
      browserReport: { status: 'available' },
    });
  });
  it('makes unknown trusted bases explicitly unavailable', async () => {
    await trustedBrowserFixture();
    runner = new ChildProcessVerificationRunner(undefined, managed);
    expect(
      (await verify()).checks.find((entry) => entry.name === 'browser-smoke')?.browserReport,
    ).toMatchObject({ status: 'unavailable', reason: expect.stringContaining('Trusted base') });
  });
});
