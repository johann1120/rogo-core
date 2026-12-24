/* eslint-disable security/detect-non-literal-fs-filename -- test-owned temporary repositories. */
// The required script's spec manifest (developer-loop-speed-and-judge-convergence
// 5.5/5.6): the runner writes the phase's `verifiedBy.specs` ∪ the delivery's
// `deferredSpecs` into the lease's state dir, passes it as ROGO_E2E_SPECS_FILE,
// and fails the check — as the change's failure, with its output — when a file is
// missing from the tree, was not selected, or is absent from the run's reports.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { IPlanFileStore } from '../../../src/change-requests/core/ports/PlanFileStore.port.js';
import type { IPriorOutputReader } from '../../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type {
  IVerificationRunLease,
  VerificationRunLease,
  VerificationRunOwner,
} from '../../../src/change-requests/core/ports/VerificationRunLease.port.js';
import type {
  IVerificationRunner,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import {
  readSpecManifest,
  SpecManifestUnreadableError,
  verifyHandler,
} from '../../../src/change-requests/infrastructure/agents/system/verify.js';
import {
  ChildProcessVerificationRunner,
  type ManagedVerificationOptions,
} from '../../../src/change-requests/infrastructure/git/ChildProcessVerificationRunner.js';
import { PlaywrightBrowserProvisioner } from '../../../src/change-requests/infrastructure/git/PlaywrightBrowserProvisioner.js';
import {
  accountForManifest,
  reportedSpecs,
} from '../../../src/change-requests/infrastructure/git/spec-manifest-report.js';
import {
  registerRepositoryService,
  resetRepositoryService,
} from '../../../src/organization/core/ports/RepositoryService.port.js';
import { plan, reads, report } from './aggregate-fixture.js';

const OWNER = { repositoryId: 'repo-1', changeRequestId: 'cr-1', activityRecordId: 'attempt-1' };
const API_SPEC = 'apps/api/test/e2e/deferred.e2e.spec.ts';
const WEB_SPEC = 'apps/web/test/e2e/plan.flow.spec.ts';

// A stand-in for verification-smoke.sh: records what it was handed, then writes
// a vitest JSON report and a Playwright JSON report into ROGO_REPORT_DIR the way
// the real api and web runs do. Its argument says how the run goes.
const SCRIPT = String.raw`import fs from 'node:fs';
import path from 'node:path';
const mode = process.argv[2];
const manifestFile = process.env.ROGO_E2E_SPECS_FILE;
const manifest = manifestFile ? fs.readFileSync(manifestFile, 'utf8').split(/\r?\n/).filter(Boolean) : [];
fs.writeFileSync(process.env.ROGO_E2E_STATE_DIR + '/observed.json', JSON.stringify({
  specsFile: manifestFile ?? null,
  manifest,
  mode: manifestFile ? fs.statSync(manifestFile).mode & 0o777 : null,
}));
if (mode === 'unselected') { console.error('e2e-stack: spec manifest file is not selected by any e2e runner'); process.exit(2); }
const dir = process.env.ROGO_REPORT_DIR;
const api = ['apps/api/test/e2e/lifecycle.e2e.spec.ts', ...manifest.filter((f) => f.startsWith('apps/api/'))];
fs.writeFileSync(path.join(dir, 'api-e2e.json'), JSON.stringify({
  testResults: api.map((file) => ({
    name: path.join(process.cwd(), file),
    status: mode === 'fail-api' && file !== api[0] ? 'failed' : 'passed',
    assertionResults: [{ status: mode === 'fail-api' && file !== api[0] ? 'failed' : 'passed' }],
  })),
}));
const web = manifest.filter((f) => f.startsWith('apps/web/') && mode !== 'drop-web');
const rootDir = path.join(process.cwd(), 'apps/web/test/e2e');
fs.writeFileSync(path.join(dir, 'web-e2e.json'), JSON.stringify({
  config: { rootDir },
  suites: [{ title: 'landing.spec.ts', specs: [{ file: 'landing.spec.ts', tests: [{ status: 'expected', results: [{ status: 'passed' }] }] }] },
    ...web.map((file) => ({ title: path.relative(rootDir, file), suites: [{ title: 'flow', specs: [{
      file: path.relative(rootDir, path.join(process.cwd(), file)),
      tests: [{ status: mode === 'skip-web' ? 'skipped' : 'expected', results: [{ status: mode === 'skip-web' ? 'skipped' : 'passed' }] }],
    }] }] }))],
}));
process.exit(mode === 'fail-api' ? 1 : 0);`;

let root: string;
let worktree: string;
let runner: ChildProcessVerificationRunner;
let acquire: Mock<IVerificationRunLease['acquire']>;
const observed: (Record<string, unknown> | null)[] = [];

const command = (mode: string): string =>
  `${process.execPath} ${path.join(worktree, 'smoke.mjs')} ${mode}`;
const verify = (specManifest: string[], mode = 'all') =>
  runner.verify(worktree, {
    install: false,
    changeRequestId: OWNER.changeRequestId,
    runOwner: OWNER,
    commands: [],
    requiredScripts: [{ name: 'browser-smoke', command: command(mode), timeoutMs: 10_000 }],
    specManifest,
  });
const smokeCheck = async (specManifest: string[], mode = 'all') => {
  const result = await verify(specManifest, mode);
  const check = result.checks.find((entry) => entry.name === 'browser-smoke');
  if (check === undefined) throw new Error('no browser-smoke check');
  return check;
};

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'rogo-spec-manifest-'));
  worktree = path.join(root, 'worktree');
  await mkdir(path.join(worktree, 'node_modules/@playwright/test'), { recursive: true });
  await mkdir(path.join(worktree, 'apps/api/test/e2e'), { recursive: true });
  await mkdir(path.join(worktree, 'apps/web/test/e2e'), { recursive: true });
  await writeFile(path.join(worktree, 'package.json'), JSON.stringify({ name: 'fixture' }));
  await writeFile(
    path.join(worktree, 'node_modules/@playwright/test/package.json'),
    JSON.stringify({ name: '@playwright/test', exports: { './cli': './cli.cjs' } }),
  );
  await writeFile(path.join(worktree, 'node_modules/@playwright/test/cli.cjs'), '');
  await writeFile(path.join(worktree, 'smoke.mjs'), SCRIPT);
  for (const file of [API_SPEC, WEB_SPEC, 'apps/api/test/e2e/lifecycle.e2e.spec.ts'])
    await writeFile(path.join(worktree, file), '');
  await writeFile(path.join(root, 'checks.env'), '');
  observed.length = 0;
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
  const release = vi.fn(async (lease: VerificationRunLease) => {
    const dir = path.join(root, 'state', lease.runId);
    observed.push(
      await readFile(path.join(dir, 'observed.json'), 'utf8')
        .then((raw) => JSON.parse(raw) as Record<string, unknown>)
        .catch(() => null),
    );
    await rm(dir, { recursive: true, force: true });
  });
  const managed: ManagedVerificationOptions = {
    stack: 'rogo-local',
    stateRoot: path.join(root, 'state'),
    browsers: new PlaywrightBrowserProvisioner(path.join(root, 'browser-cache')),
    requiredKeyGaps: vi.fn(() => Promise.resolve({ missing: [], empty: [] })),
    leases: { acquire, release, reconcile: vi.fn(() => Promise.resolve()) },
  };
  runner = new ChildProcessVerificationRunner(
    () => Promise.resolve({ file: path.join(root, 'checks.env'), envPath: '.env', maskKeys: [] }),
    managed,
  );
});
afterEach(async () => {
  resetRepositoryService();
  await rm(root, { recursive: true, force: true });
});

describe('the required script spec manifest (runner)', () => {
  it('writes the manifest into the lease state dir, passes ROGO_E2E_SPECS_FILE, and passes when every file is reported', async () => {
    const check = await smokeCheck([API_SPEC, WEB_SPEC]);
    expect(check.ok).toBe(true);
    expect(check.specManifest).toEqual([
      { file: API_SPEC, status: 'passed' },
      { file: WEB_SPEC, status: 'passed' },
    ]);
    const seen = observed[0];
    expect(seen?.['manifest']).toEqual([API_SPEC, WEB_SPEC]);
    expect(seen?.['mode']).toBe(0o600);
    const lease = (await acquire.mock.results[0]?.value) as VerificationRunLease | undefined;
    expect(seen?.['specsFile']).toBe(
      path.join(await realpath(path.join(root, 'state')), lease?.runId ?? '', 'specs.txt'),
    );
    expect(String(seen?.['specsFile'])).not.toContain(worktree);
  });

  it('an empty manifest runs exactly as before: no file, no env, no manifest result', async () => {
    const check = await smokeCheck([]);
    expect(check.ok).toBe(true);
    expect(check).not.toHaveProperty('specManifest');
    expect(observed[0]?.['specsFile']).toBeNull();
  });

  it('a manifest file missing from the tree fails the check before any lease, as a change failure', async () => {
    const check = await smokeCheck([API_SPEC, 'apps/api/test/e2e/gone.e2e.spec.ts']);
    expect(check.ok).toBe(false);
    expect(check.environmentFailure).toBeUndefined();
    expect(check.specManifest).toEqual([
      { file: API_SPEC, status: 'not_run' },
      { file: 'apps/api/test/e2e/gone.e2e.spec.ts', status: 'missing' },
    ]);
    expect(check.outputTail).toContain(
      '- apps/api/test/e2e/gone.e2e.spec.ts: MISSING: not a file in the delivered tree',
    );
    expect(acquire).not.toHaveBeenCalled();
  });

  it('a path that is not repository-relative is refused as invalid', async () => {
    const check = await smokeCheck(['../outside.e2e.spec.ts']);
    expect(check.ok).toBe(false);
    expect(check.specManifest).toEqual([{ file: '../outside.e2e.spec.ts', status: 'invalid' }]);
    expect(acquire).not.toHaveBeenCalled();
  });

  it('a file the script did not select fails with the script output and the file not run', async () => {
    const check = await smokeCheck([WEB_SPEC], 'unselected');
    expect(check.ok).toBe(false);
    expect(check.exitCode).toBe(2);
    expect(check.outputTail).toContain('not selected by any e2e runner');
    expect(check.specManifest).toEqual([{ file: WEB_SPEC, status: 'not_run' }]);
  });

  it('a file absent from the run report fails the check even when the script exits 0', async () => {
    const check = await smokeCheck([API_SPEC, WEB_SPEC], 'drop-web');
    expect(check.exitCode).toBe(0);
    expect(check.ok).toBe(false);
    expect(check.specManifest).toEqual([
      { file: API_SPEC, status: 'passed' },
      { file: WEB_SPEC, status: 'not_run' },
    ]);
    expect(check.outputTail).toContain(`- ${WEB_SPEC}: NOT RUN: absent from the run's reports`);
  });

  it('a file whose tests were all skipped did not run', async () => {
    const check = await smokeCheck([WEB_SPEC], 'skip-web');
    expect(check.ok).toBe(false);
    expect(check.specManifest).toEqual([{ file: WEB_SPEC, status: 'not_run' }]);
  });

  it('a reported failing file is failed', async () => {
    const check = await smokeCheck([API_SPEC], 'fail-api');
    expect(check.ok).toBe(false);
    expect(check.specManifest).toEqual([{ file: API_SPEC, status: 'failed' }]);
  });
});

// The specs a manifest runs without the stack (scripts/e2e-stack.sh, e2e-to-integration-tests 6.5)
// report through their own package scripts: integration in `api.json`, sim in `sim.json`, web
// unit in `web.json` — vitest JSON, read beside the e2e runs' reports.
describe('the spec manifest report: integration, sim and web unit reports', () => {
  it('accounts for a manifest int, sim and web unit spec from api.json, sim.json and web.json', async () => {
    const reports = path.join(worktree, '.reports');
    await mkdir(reports);
    const INT = 'apps/api/test/integration/store.int.spec.ts';
    const SIM = 'apps/api/test/sim/redo.sim.spec.ts';
    const WEB_UNIT = 'apps/web/src/shared/Pill.spec.tsx';
    const vitest = (file: string, status: 'passed' | 'failed') =>
      JSON.stringify({
        testResults: [
          {
            name: path.join(worktree, file),
            status,
            assertionResults: [{ status }],
          },
        ],
      });
    await writeFile(path.join(reports, 'api.json'), vitest(INT, 'passed'));
    await writeFile(path.join(reports, 'sim.json'), vitest(SIM, 'failed'));
    await writeFile(path.join(reports, 'web.json'), vitest(WEB_UNIT, 'passed'));
    const prepared = { files: [INT, SIM, WEB_UNIT], invalid: [], missing: [] };
    expect(accountForManifest(prepared, await reportedSpecs(reports, worktree))).toEqual([
      { file: INT, status: 'passed' },
      { file: SIM, status: 'failed' },
      { file: WEB_UNIT, status: 'passed' },
    ]);
  });
});

const PHASE = { phaseId: 'phase-2', phaseNumber: 2 };
const plans = (steps: Record<string, unknown>[]): IPlanFileStore =>
  ({
    read: () => Promise.resolve({ phases: [{ steps: [{ id: 'S1' }] }, { steps }] } as never),
  }) as unknown as IPlanFileStore;
const outputs = (fields: Record<string, unknown>): IPriorOutputReader =>
  ({
    latestOutputs: () => Promise.resolve([]),
    latestOutputsPerPhase: () =>
      Promise.resolve([
        { phaseId: 'phase-1', phaseNumber: 1, output: { deferredSpecs: ['old.e2e.spec.ts'] } },
        {
          phaseId: PHASE.phaseId,
          phaseNumber: 2,
          output: {
            shape: 'structured',
            payload: { deferredSpecs: ['ignored.e2e.spec.ts'] },
            ...fields,
          },
        },
      ]),
  }) as unknown as IPriorOutputReader;
const context = (phase: typeof PHASE | null = PHASE) =>
  ({
    ...OWNER,
    worktreePath: worktree,
    crDocsDir: '_rogo/change-requests/CR-1-x',
    phase,
  }) as unknown as AgentContext;

const aggregateContext = (spec = WEB_SPEC) => ({
  ...context(null),
  upstreamRead: reads(
    [report('dev-1', 'phase-1', { deferred: [API_SPEC] }), report('dev-2', 'phase-2')],
    null,
    [plan('plan-1', false, [spec, spec])],
  ),
});
const sources = {
  plans: () => plans([]),
  outputs: () => outputs({}),
  phases: () => Promise.resolve([{ phaseId: 'phase-1', phaseNumber: 1 }, PHASE]),
};

describe('the required script spec manifest (local_verification)', () => {
  beforeAll(() => {
    registerActivityContracts();
  });
  it("reads the phase's steps' verifiedBy.specs and this phase's delivery's deferredSpecs, deduplicated", async () => {
    const files = await readSpecManifest(context(), {
      plans: () =>
        plans([
          { id: 'S2', verifiedBy: { specs: [WEB_SPEC] } },
          { id: 'S3', verifiedBy: { specs: [`./${API_SPEC}`] } },
          { id: 'S4' },
        ]),
      outputs: () => outputs({ deferredSpecs: [API_SPEC, 'apps/api/test/e2e/more.e2e.spec.ts'] }),
    });
    expect(files).toEqual([WEB_SPEC, API_SPEC, 'apps/api/test/e2e/more.e2e.spec.ts']);
    expect(await readSpecManifest(context(null))).toEqual([]);
  });

  it('hands the manifest to the runner and sends an unrun spec back to the developer as a rejection with its output', async () => {
    const settings = {
      verification: {
        install: false,
        commands: [],
        scripts: { 'browser-smoke': { command: command('drop-web') } },
        requiredScripts: ['browser-smoke'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    const seen: VerifyOptions[] = [];
    const spy: IVerificationRunner = {
      verify: (tree, options) => {
        if (options !== undefined) seen.push(options);
        return runner.verify(tree, options);
      },
    };
    const result = await verifyHandler(aggregateContext(), spy, sources);
    expect(seen[0]?.specManifest).toEqual([WEB_SPEC, API_SPEC]);
    expect(result.status).toBe('success');
    expect(result.outputData).toMatchObject({ decision: 'rejected' });
    const comments = String((result.outputData as Record<string, unknown> | null)?.['comments']);
    expect(comments).toContain('Deferred specs (the required script must run each one):');
    expect(comments).toContain(`- ${WEB_SPEC}: NOT RUN`);
    expect(comments).toContain(`- ${API_SPEC}: passed`);
  });

  it('a passing run names the deferred specs it ran', async () => {
    const settings = {
      verification: {
        install: false,
        commands: [],
        scripts: { 'browser-smoke': { command: command('all') } },
        requiredScripts: ['browser-smoke'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    const result = await verifyHandler(aggregateContext(API_SPEC), runner, sources);
    expect(result.outputData).toMatchObject({ decision: 'approved' });
    expect(String((result.outputData as Record<string, unknown> | null)?.['comments'])).toContain(
      `- ${API_SPEC}: passed`,
    );
  });

  it('fails closed: a plan or delivery that cannot be read blocks the run instead of passing it without its specs', async () => {
    const settings = {
      verification: {
        install: false,
        commands: [],
        scripts: { 'browser-smoke': { command: command('all') } },
        requiredScripts: ['browser-smoke'],
      },
    };
    registerRepositoryService({ findById: () => Promise.resolve({ settings }) } as never);
    const unreadable = {
      read: () => Promise.reject(new Error('plan.yaml: bad yaml')),
    } as unknown as IPlanFileStore;
    const lost = {
      latestOutputsPerPhase: () => Promise.reject(new Error('db down')),
    } as unknown as IPriorOutputReader;
    const verify = vi.fn(runner.verify.bind(runner));

    await expect(
      readSpecManifest(context(), { plans: () => unreadable, outputs: () => outputs({}) }),
    ).rejects.toBeInstanceOf(SpecManifestUnreadableError);
    await expect(
      readSpecManifest(context(), { plans: () => plans([{ id: 'S2' }]), outputs: () => lost }),
    ).rejects.toBeInstanceOf(SpecManifestUnreadableError);
    for (const upstreamRead of [reads(undefined, null, []), reads()]) {
      const result = await verifyHandler(
        { ...context(null), upstreamRead },
        { verify },
        { ...sources, phases: () => Promise.resolve([]) },
      );
      expect(result.status).toBe('blocked');
      expect(result.errorMessage).toMatch(
        /spec manifest's (plan file|developer delivery) could not be read/,
      );
    }
    expect(verify).not.toHaveBeenCalled();
  });
});
