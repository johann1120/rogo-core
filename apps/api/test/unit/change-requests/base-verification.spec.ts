// `base_verification` on fakes (_plans/early-lint-and-lint-limits.md 3.1, 3.2, 3.6, 3.7): its
// passed / red / unavailable facts through the CR store; the base-SHA re-run rule; a base that moved
// while it ran (the Planner's section retired with base-verification-runs-the-developer-gate-checks
// 2.5). Phase 4 (4.11): the fact fenced to the run that writes
// it, each check's own state, its start and end, and a stopped run's closing fact.
// _plans/base-verification-runs-the-developer-gate-checks.md Phase 1: the runner is handed the
// developer's checks whole (1.1), an invalid policy is refused (1.2), the fact is keyed by the
// commands it was judged by (1.3), no estimate of the commands' time skips the run (1.4, retired on
// prod CR-3: it refused a run that takes minutes), and the run's writes outside the CR docs folder are put back (1.5).
import { describe, expect, it } from 'vitest';

import { crDocsDirRel } from '../../../src/change-requests/core/deliverables/layout.js';
import {
  resolveVerificationCommands,
  resolveVerificationPolicy,
  verificationLimitsOf,
} from '../../../src/change-requests/core/domain/verification-policy.js';
import type {
  IVerificationRunner,
  VerificationCheck,
  VerificationResult,
  VerifyOptions,
} from '../../../src/change-requests/core/ports/VerificationRunner.port.js';
import { writeDecided } from '../../../src/change-requests/core/run-history/cr-store-write.js';
import {
  baseChecksKey,
  baseParkForCurrentBase,
  baseRunChecksOf,
  baseVerification,
  baseVerificationFactOf,
  recordBaseVerificationUnavailable,
  recordedForCurrentBase,
} from '../../../src/change-requests/core/verification/base-verification.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import {
  FakeCrStore,
  startFakeRecovery,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';

const LIMITS = verificationLimitsOf();
// The developer's checks with no settings: what the handler resolves for a repository with none.
const CHECKS = baseRunChecksOf({});
const check = (over: Partial<VerificationCheck>): VerificationCheck => ({
  name: 'lint',
  command: 'pnpm run lint',
  exitCode: 0,
  ok: true,
  outputTail: '',
  ...over,
});
const green: VerificationResult = {
  packageManager: 'pnpm',
  checks: [
    check({ name: 'install', command: 'pnpm install --frozen-lockfile' }),
    check({ name: 'lint' }),
    check({ name: 'typecheck', command: 'pnpm run typecheck' }),
  ],
};

async function harness(baseSha: string | null = 'base-1') {
  const store = createInMemoryStore();
  const crs = new FakeChangeRequestService(store);
  const repositoryId = 'repo-1';
  const now = new Date();
  store.repositories.set(repositoryId, {
    id: repositoryId,
    projectId: 'project-1',
    name: 'fixture',
    description: null,
    repoUrl: 'file:///fixture.git',
    defaultBranch: 'main',
    clonePath: null,
    settings: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  const cr = await crs.create({ repositoryId, title: 'base checks', requirements: 'r' });
  const row = store.changeRequests.get(cr.id);
  if (row === undefined) throw new Error('no row');
  store.changeRequests.set(cr.id, { ...row, worktreePath: '/wt/cr-1', baseSha });
  return { store, crs, crStore: new FakeCrStore(store), crId: cr.id };
}

function runner(answer: VerificationResult | Error, onRun?: () => void) {
  const calls: VerifyOptions[] = [];
  const fake: Pick<IVerificationRunner, 'verify'> = {
    verify: (_worktree, options) => {
      calls.push(options ?? {});
      onRun?.();
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
  return { fake, calls };
}

function runningFact(runId: string, baseSha: string) {
  return {
    baseSha,
    outcome: 'running' as const,
    red: [],
    reason: null,
    ran: [],
    durationMs: 0,
    at: new Date(0).toISOString(),
    startedAt: new Date(0).toISOString(),
    checks: [],
    runId,
    generation: 0,
  };
}

async function putFact(
  h: Awaited<ReturnType<typeof harness>>,
  result: ReturnType<typeof runningFact>,
): Promise<void> {
  await writeDecided(h.crStore, h.crId, () => ({
    change: { kind: 'baseVerificationRecorded', result },
    opId: `test:${result.runId}`,
  }));
}

// A promise a test opens by hand: `open()` resolves it.
function gateOf(): { promise: Promise<true>; open: () => void } {
  const opener: { open: () => void } = { open: notYet };
  const promise = new Promise<true>((resolve) => {
    opener.open = () => {
      resolve(true);
    };
  });
  return {
    promise,
    open: () => {
      opener.open();
    },
  };
}

function notYet(): void {
  // The promise's executor replaces it before anyone can call it.
}

// A runner that holds its run until released, so a second run can start meanwhile.
function heldRunner(answer: VerificationResult) {
  const started = gateOf();
  const gate = gateOf();
  const fake: Pick<IVerificationRunner, 'verify'> = {
    verify: async () => {
      started.open();
      await gate.promise;
      return answer;
    },
  };
  return {
    fake,
    running: started.promise,
    release: gate.open,
  };
}

describe('baseVerification — what it asks the runner for', () => {
  it("the developer's checks whole — the frozen limits, the base, its writes put back outside the CR docs folder", async () => {
    const h = await harness();
    const { fake, calls } = runner(green);
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: fake, store: h.crStore, changeRequests: h.crs },
    );
    const cr = await h.crs.findById(h.crId);
    if (cr === null) throw new Error('no cr');
    expect(calls).toEqual([
      {
        ...resolveVerificationPolicy({}, 'completion').options,
        changeRequestId: h.crId,
        baseCommit: 'base-1',
        undoWrites: true,
        keepWritesUnder: [crDocsDirRel(cr.crNumber, cr.slug)],
      },
    ]);
    // No settings: the repository's own lint, typecheck and test scripts — nothing named.
    expect(calls[0]?.scripts).toBeUndefined();
    expect(calls[0]?.commands).toBeUndefined();
    expect(calls[0]?.limits).toEqual(LIMITS);
  });

  it("the repository's commands and install rule, less its required scripts, are handed on", async () => {
    const h = await harness();
    const { fake, calls } = runner(green);
    const settings = {
      verification: {
        commands: ['pnpm lint', 'pnpm test', 'pnpm e2e'],
        install: false,
        scripts: { e2e: { command: 'pnpm e2e' } },
        requiredScripts: ['e2e'],
      },
    };
    await baseVerification(
      { changeRequestId: h.crId, checks: baseRunChecksOf(settings) },
      { runner: fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(calls[0]).toMatchObject({
      commands: ['pnpm lint', 'pnpm test'],
      excludeCommands: ['pnpm e2e'],
      install: false,
    });
    expect(calls[0]?.requiredScripts).toBeUndefined();
  });

  it('an invalid policy is refused before anything runs: unavailable with its error', async () => {
    const h = await harness();
    const { fake, calls } = runner(green);
    const checks = baseRunChecksOf({ verification: { timeoutMs: -1 } });
    expect(checks.error).toBeDefined();
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks },
      { runner: fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(calls).toEqual([]);
    expect(outcome).toMatchObject({ kind: 'recorded', fact: { outcome: 'unavailable', ran: [] } });
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.reason).toBe(
      `the verification policy is invalid: ${String(checks.error)}`,
    );
  });
});

describe('baseVerification — no estimate skips the run (1.4, retired)', () => {
  it('the checks always run, whatever their limits add up to: only a real timeout ends them', async () => {
    const h = await harness();
    const { fake, calls } = runner(green);
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: fake, store: h.crStore, changeRequests: h.crs, now: () => 0 },
    );
    expect(calls).toHaveLength(1);
    expect(outcome).toMatchObject({ kind: 'recorded', fact: { outcome: 'passed' } });
  });
});

describe('baseVerification — the commands it was judged by (1.3)', () => {
  it('the fact records the key of its commands', async () => {
    const h = await harness();
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.checksKey).toBe(CHECKS.key);
  });

  it('a lint-only pass recorded before the key (none on the fact) is no result: the base runs again', async () => {
    const h = await harness();
    await writeDecided(h.crStore, h.crId, () => ({
      change: {
        kind: 'baseVerificationRecorded',
        result: {
          baseSha: 'base-1',
          outcome: 'passed',
          red: [],
          reason: null,
          ran: ['install', 'lint', 'typecheck'],
          durationMs: 10,
          at: new Date(0).toISOString(),
        },
      },
      opId: 'test:legacy',
    }));
    expect(
      await recordedForCurrentBase(h.crId, CHECKS.key, { store: h.crStore, changeRequests: h.crs }),
    ).toBeNull();
    const again = runner(green);
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(outcome.kind).toBe('recorded');
    expect(again.calls).toHaveLength(1);
  });

  it('the same base with other configured commands runs again', async () => {
    const h = await harness();
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    const configured = baseRunChecksOf({ verification: { commands: ['pnpm test'] } });
    expect(configured.key).not.toBe(CHECKS.key);
    const again = runner(green);
    await baseVerification(
      { changeRequestId: h.crId, checks: configured },
      { runner: again.fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(again.calls).toHaveLength(1);
  });

  it('the key follows what selects the commands, not their limits or the install rule', () => {
    expect(baseRunChecksOf({ verification: { install: false, timeoutMs: 1000 } }).key).toBe(
      CHECKS.key,
    );
    expect(baseChecksKey({ commands: ['pnpm test'] })).not.toBe(baseChecksKey({}));
    expect(baseChecksKey({ excludeCommands: ['pnpm e2e'] })).not.toBe(baseChecksKey({}));
  });

  it("a failure record with no run in progress never takes another check's pass as this run's result", async () => {
    const h = await harness();
    const legacy = {
      baseSha: 'base-1',
      outcome: 'passed' as const,
      red: [],
      reason: null,
      ran: ['lint'],
      durationMs: 1,
      at: new Date(0).toISOString(),
    };
    await writeDecided(h.crStore, h.crId, () => ({
      change: { kind: 'baseVerificationRecorded', result: legacy },
      opId: 'test:legacy',
    }));
    expect(
      await recordBaseVerificationUnavailable(
        { changeRequestId: h.crId, reason: 'no slot', checksKey: CHECKS.key },
        { store: h.crStore, changeRequests: h.crs },
      ),
    ).toMatchObject({ outcome: 'unavailable', reason: 'no slot', checksKey: CHECKS.key });
  });
});

describe('baseVerification — the fact it records', () => {
  it('passed: both scripts green → passed with the base SHA', async () => {
    const h = await harness();
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(outcome).toMatchObject({
      kind: 'recorded',
      fact: { outcome: 'passed', baseSha: 'base-1' },
    });
    expect((await h.crStore.read(h.crId))?.view.baseVerification).toMatchObject({
      baseSha: 'base-1',
      outcome: 'passed',
      red: [],
      reason: null,
      ran: ['install', 'lint', 'typecheck'],
    });
  });

  it.each([
    ['red lint', ['lint']],
    ['red typecheck', ['typecheck']],
    ['both red', ['lint', 'typecheck']],
  ] as const)('%s → red, naming each red script with its output', async (_label, reds) => {
    const h = await harness();
    const result: VerificationResult = {
      packageManager: 'pnpm',
      checks: green.checks.map((c) =>
        (reds as readonly string[]).includes(c.name)
          ? { ...c, ok: false, exitCode: 1, outputTail: `${c.name}: src/a.ts error` }
          : c,
      ),
    };
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(result).fake, store: h.crStore, changeRequests: h.crs },
    );
    const fact = (await h.crStore.read(h.crId))?.view.baseVerification;
    expect(fact?.outcome).toBe('red');
    expect(fact?.red.map((c) => [c.name, c.output])).toEqual(
      reds.map((name) => [name, `${name}: src/a.ts error`]),
    );
  });

  it('install broke → unavailable with the reason, nothing thrown', async () => {
    const h = await harness();
    const broken: VerificationResult = {
      packageManager: 'pnpm',
      checks: [
        check({
          name: 'install',
          command: 'pnpm install --frozen-lockfile',
          ok: false,
          exitCode: 1,
          outputTail: 'ERR_PNPM_FETCH_401 fetch failed',
        }),
      ],
    };
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(broken).fake, store: h.crStore, changeRequests: h.crs },
    );
    const fact = (await h.crStore.read(h.crId))?.view.baseVerification;
    expect(fact).toMatchObject({ outcome: 'unavailable', red: [] });
    expect(fact?.reason).toContain('ERR_PNPM_FETCH_401');
  });

  it('the run crashed → unavailable with the reason, nothing thrown', async () => {
    const h = await harness();
    await expect(
      baseVerification(
        { changeRequestId: h.crId, checks: CHECKS },
        { runner: runner(new Error('spawn died')).fake, store: h.crStore, changeRequests: h.crs },
      ),
    ).resolves.toMatchObject({ kind: 'recorded', fact: { outcome: 'unavailable' } });
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.reason).toContain('spawn died');
  });

  it('a stopped run closes its own fact unavailable (never left running) and rethrows (4.11)', async () => {
    const h = await harness();
    const controller = new AbortController();
    controller.abort(new Error('cancelled'));
    await expect(
      baseVerification(
        { changeRequestId: h.crId, checks: CHECKS, signal: controller.signal, runId: 'run-a' },
        { runner: runner(new Error('aborted')).fake, store: h.crStore, changeRequests: h.crs },
      ),
    ).rejects.toThrow('aborted');
    const fact = (await h.crStore.read(h.crId))?.view.baseVerification;
    expect(fact).toMatchObject({ outcome: 'unavailable', runId: 'run-a' });
    expect(fact?.reason).toContain('stopped');
    // Unavailable is no result: the next chance runs it again.
    expect(
      await recordedForCurrentBase(h.crId, CHECKS.key, { store: h.crStore, changeRequests: h.crs }),
    ).toBeNull();
  });

  it.each([
    [
      'timed out',
      check({ ok: false, exitCode: -1, timedOut: true }),
      'reached its execution limit',
    ],
    [
      'spawn failure',
      check({ ok: false, exitCode: -1, spawnError: { code: 'ENOENT', message: 'pnpm not found' } }),
      'pnpm not found',
    ],
    [
      'environment failure',
      check({ ok: false, exitCode: 1, environmentFailure: 'the base lacks the executable' }),
      'the base lacks the executable',
    ],
  ] as const)('%s alone → unavailable', (_label, failed, reason) => {
    const fact = baseVerificationFactOf(
      { packageManager: 'pnpm', checks: [failed] },
      'base-1',
      10,
      new Date(0),
    );
    expect(fact).toMatchObject({ outcome: 'unavailable', red: [] });
    expect(fact.reason).toContain(reason);
  });

  it('mixed: a red lint beside a timed-out typecheck → red with the lint, the time out as the reason', () => {
    const fact = baseVerificationFactOf(
      {
        packageManager: 'pnpm',
        checks: [
          check({ ok: false, exitCode: 1, outputTail: 'src/a.ts: error' }),
          check({
            name: 'typecheck',
            command: 'pnpm run typecheck',
            ok: false,
            exitCode: -1,
            timedOut: true,
          }),
        ],
      },
      'base-1',
      10,
      new Date(0),
    );
    expect(fact.outcome).toBe('red');
    expect(fact.red.map((c) => c.name)).toEqual(['lint']);
    expect(fact.reason).toContain('pnpm run typecheck reached its execution limit');
  });

  it('nothing to check (no lint, no typecheck) → passed, ran nothing', () => {
    expect(
      baseVerificationFactOf(
        { packageManager: 'pnpm', checks: [], skipped: 'no checks detected' },
        'base-1',
        0,
        new Date(0),
      ),
    ).toMatchObject({ outcome: 'passed', ran: [] });
  });
});

describe('baseVerification — once per base', () => {
  it('a fact already recorded for the same base: the runner is not called', async () => {
    const h = await harness();
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    const again = runner(green);
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(outcome.kind).toBe('already');
    expect(again.calls).toEqual([]);
    expect(
      await recordedForCurrentBase(h.crId, CHECKS.key, { store: h.crStore, changeRequests: h.crs }),
    ).not.toBeNull();
  });

  it('while its commands run the fact reads running (the CR page shows it), then its result', async () => {
    const h = await harness();
    let during: string | undefined;
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      {
        runner: {
          verify: async () => {
            during = (await h.crStore.read(h.crId))?.view.baseVerification?.outcome;
            return green;
          },
        },
        store: h.crStore,
        changeRequests: h.crs,
      },
    );
    expect(during).toBe('running');
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.outcome).toBe('passed');
  });

  it('a running fact left by a run that died is no result: the failure record closes it as that run’s, and it runs again', async () => {
    const h = await harness();
    // A run whose worker died after recording `running`: nothing closed it.
    await putFact(h, runningFact('run-dead', 'base-1'));
    expect(
      await recordedForCurrentBase(h.crId, CHECKS.key, { store: h.crStore, changeRequests: h.crs }),
    ).toBeNull();
    expect(
      await recordBaseVerificationUnavailable(
        { changeRequestId: h.crId, reason: 'timed out', checksKey: CHECKS.key },
        { store: h.crStore, changeRequests: h.crs },
      ),
    ).toMatchObject({ outcome: 'unavailable', runId: 'run-dead', baseSha: 'base-1' });
    const again = runner(green);
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, store: h.crStore, changeRequests: h.crs },
    );
    // Unavailable could not judge the base: the next chance runs it again (4.11).
    expect(again.calls).toHaveLength(1);
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.outcome).toBe('passed');
  });

  it('a different base: it runs again and replaces the fact', async () => {
    const h = await harness();
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    await h.crs.recordBaseSha(h.crId, 'base-2');
    const again = runner(green);
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(again.calls).toHaveLength(1);
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.baseSha).toBe('base-2');
  });

  it('the base moved while it ran: its result is not recorded', async () => {
    const h = await harness();
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      {
        runner: runner(green, () => {
          void h.crs.recordBaseSha(h.crId, 'base-moved');
        }).fake,
        store: h.crStore,
        changeRequests: h.crs,
      },
    );
    expect(outcome.kind).toBe('stale');
    // No result for the old base: only its `running` mark, which counts as none.
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.outcome).toBe('running');
  });

  it('no base or no worktree yet: not run, nothing recorded', async () => {
    const h = await harness(null);
    const { fake, calls } = runner(green);
    await expect(
      baseVerification(
        { changeRequestId: h.crId, checks: CHECKS },
        { runner: fake, store: h.crStore, changeRequests: h.crs },
      ),
    ).resolves.toMatchObject({ kind: 'not_run' });
    expect(calls).toEqual([]);
  });

  it("the run's own failure is recorded unavailable for the current base — never over its own fact", async () => {
    const h = await harness();
    const deps = { store: h.crStore, changeRequests: h.crs };
    expect(
      await recordBaseVerificationUnavailable(
        { changeRequestId: h.crId, reason: 'timed out', checksKey: CHECKS.key },
        deps,
      ),
    ).toMatchObject({ outcome: 'unavailable', baseSha: 'base-1', reason: 'timed out' });
    await h.crs.recordBaseSha(h.crId, 'base-2');
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, ...deps },
    );
    expect(
      await recordBaseVerificationUnavailable(
        { changeRequestId: h.crId, reason: 'late', checksKey: CHECKS.key },
        deps,
      ),
    ).toMatchObject({ outcome: 'passed', baseSha: 'base-2' });
  });
});

describe('named scripts (resolveVerificationCommands)', () => {
  it('a named script the repository lacks is a notRun check — no mode leaves it out', () => {
    expect(
      resolveVerificationCommands('pnpm', { scripts: ['typecheck'] }, {}).commands[0]?.notRun,
    ).toContain('no "typecheck" script');
  });
});

describe('baseVerification — the fact is its run’s (4.11)', () => {
  it('a result from a run that lost the fact to a newer run is refused: the newer run’s stands', async () => {
    const h = await harness();
    const old = heldRunner(green);
    const first = baseVerification(
      { changeRequestId: h.crId, checks: CHECKS, runId: 'run-old' },
      { runner: old.fake, store: h.crStore, changeRequests: h.crs },
    );
    await old.running;
    // A newer run takes the fact over (its `running` replaces the old one's) and finishes red.
    const red: VerificationResult = {
      packageManager: 'pnpm',
      checks: [check({ ok: false, exitCode: 1, outputTail: 'src/a.ts: error' })],
    };
    const newer = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS, runId: 'run-new' },
      { runner: runner(red).fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(newer).toMatchObject({ kind: 'recorded', fact: { outcome: 'red', runId: 'run-new' } });
    old.release();
    await expect(first).resolves.toMatchObject({ kind: 'superseded' });
    expect((await h.crStore.read(h.crId))?.view.baseVerification).toMatchObject({
      outcome: 'red',
      runId: 'run-new',
    });
  });

  it('a result from a run that started before a recovery (same base) is refused', async () => {
    const h = await harness();
    const old = heldRunner(green);
    const first = baseVerification(
      { changeRequestId: h.crId, checks: CHECKS, runId: 'run-old' },
      { runner: old.fake, store: h.crStore, changeRequests: h.crs },
    );
    await old.running;
    const before = await h.crStore.read(h.crId);
    startFakeRecovery(h.store, h.crId, (before?.generation ?? 0) + 1, 'restart');
    old.release();
    await expect(first).resolves.toMatchObject({ kind: 'superseded' });
    // Its result is not this generation's: still no judged fact for the base.
    expect(
      await recordedForCurrentBase(h.crId, CHECKS.key, { store: h.crStore, changeRequests: h.crs }),
    ).toBeNull();
  });

  it('a result from a run that started before a recovery that also moved the base is not recorded', async () => {
    const h = await harness();
    const old = heldRunner(green);
    const first = baseVerification(
      { changeRequestId: h.crId, checks: CHECKS, runId: 'run-old' },
      { runner: old.fake, store: h.crStore, changeRequests: h.crs },
    );
    await old.running;
    const before = await h.crStore.read(h.crId);
    startFakeRecovery(h.store, h.crId, (before?.generation ?? 0) + 1, 'reset');
    await h.crs.recordBaseSha(h.crId, 'base-2');
    old.release();
    await expect(first).resolves.toMatchObject({ kind: 'stale' });
    expect((await h.crStore.read(h.crId))?.view.baseVerification?.outcome).not.toBe('passed');
  });

  it('a delayed failure record never makes a newer base read as checked', async () => {
    const h = await harness();
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    await h.crs.recordBaseSha(h.crId, 'base-2');
    // The old run's failure is recorded late, after the base moved.
    await recordBaseVerificationUnavailable(
      { changeRequestId: h.crId, reason: 'timed out', checksKey: CHECKS.key },
      { store: h.crStore, changeRequests: h.crs },
    );
    expect(
      await recordedForCurrentBase(h.crId, CHECKS.key, { store: h.crStore, changeRequests: h.crs }),
    ).toBeNull();
    const again = runner(green);
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(again.calls).toHaveLength(1);
    expect((await h.crStore.read(h.crId))?.view.baseVerification).toMatchObject({
      baseSha: 'base-2',
      outcome: 'passed',
    });
  });

  it('a delayed failure record never closes a result its base already has', async () => {
    const h = await harness();
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(green).fake, store: h.crStore, changeRequests: h.crs },
    );
    expect(
      await recordBaseVerificationUnavailable(
        { changeRequestId: h.crId, reason: 'timed out', checksKey: CHECKS.key },
        { store: h.crStore, changeRequests: h.crs },
      ),
    ).toMatchObject({ outcome: 'passed' });
  });

  it('each check keeps its own state: a timed-out check is unavailable, never passed', () => {
    const fact = baseVerificationFactOf(
      {
        packageManager: 'pnpm',
        checks: [
          check({ name: 'install', command: 'pnpm install --frozen-lockfile' }),
          check({ ok: false, exitCode: 1, outputTail: 'src/a.ts: error' }),
          check({
            name: 'typecheck',
            command: 'pnpm run typecheck',
            ok: false,
            exitCode: -1,
            timedOut: true,
          }),
        ],
      },
      'base-1',
      10,
      new Date(0),
    );
    expect(fact.checks?.map((c) => [c.name, c.state])).toEqual([
      ['install', 'passed'],
      ['lint', 'failed'],
      ['typecheck', 'unavailable'],
    ]);
    expect(fact.checks?.[2]?.reason).toContain('execution limit');
  });

  it('a failed install is unavailable on its own line', () => {
    const fact = baseVerificationFactOf(
      {
        packageManager: 'pnpm',
        checks: [
          check({
            name: 'install',
            command: 'pnpm install --frozen-lockfile',
            ok: false,
            exitCode: 1,
            environmentFailure: 'the lockfile is out of date',
          }),
        ],
      },
      'base-1',
      10,
      new Date(0),
    );
    expect(fact.outcome).toBe('unavailable');
    expect(fact.checks).toEqual([
      { name: 'install', state: 'unavailable', reason: expect.stringContaining('lockfile') },
    ]);
  });

  it('a recorded result names its run, its generation and when it started and ended', async () => {
    const h = await harness();
    let clock = 1000;
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS, runId: 'run-a' },
      {
        runner: runner(green, () => {
          clock += 5000;
        }).fake,
        store: h.crStore,
        changeRequests: h.crs,
        now: () => clock,
      },
    );
    expect(outcome).toMatchObject({
      kind: 'recorded',
      fact: {
        runId: 'run-a',
        generation: (await h.crStore.read(h.crId))?.generation,
        startedAt: new Date(1000).toISOString(),
        at: new Date(6000).toISOString(),
        durationMs: 5000,
      },
    });
  });
});

// base-verification-runs-the-developer-gate-checks 3.3: a restart (`restartCr` → `redoFrom` the
// first step → `startOver`) records the target's head as the base (`recordBaseSha`,
// prepare-redo.spec "starts over on the latest target branch"); what the base run does next.
describe('baseVerification — after a restart', () => {
  const redResult: VerificationResult = {
    packageManager: 'pnpm',
    checks: [
      check({
        name: 'test',
        command: 'pnpm run test',
        ok: false,
        exitCode: 1,
        failingTests: ['src/a.spec.ts > adds'],
      }),
    ],
  };

  it('the target fixed: the new base is checked, and asks for no park', async () => {
    const h = await harness();
    const deps = { store: h.crStore, changeRequests: h.crs };
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(redResult).fake, ...deps },
    );
    expect(await baseParkForCurrentBase(h.crId, CHECKS.key, deps)).toMatchObject({
      reason: 'base_red',
    });
    await h.crs.recordBaseSha(h.crId, 'base-fixed');
    const again = runner(green);
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, ...deps },
    );
    expect(again.calls).toHaveLength(1);
    expect(outcome).toMatchObject({
      kind: 'recorded',
      fact: { baseSha: 'base-fixed', outcome: 'passed' },
    });
    expect(await baseParkForCurrentBase(h.crId, CHECKS.key, deps)).toBeNull();
  });

  it('the target unmoved: the base is already red, nothing runs, and it parks again at once', async () => {
    const h = await harness();
    const deps = { store: h.crStore, changeRequests: h.crs };
    await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: runner(redResult).fake, ...deps },
    );
    await h.crs.recordBaseSha(h.crId, 'base-1');
    const again = runner(green);
    const outcome = await baseVerification(
      { changeRequestId: h.crId, checks: CHECKS },
      { runner: again.fake, ...deps },
    );
    expect(again.calls).toEqual([]);
    expect(outcome).toMatchObject({ kind: 'already', fact: { outcome: 'red' } });
    expect((await baseParkForCurrentBase(h.crId, CHECKS.key, deps))?.message).toContain(
      '- src/a.spec.ts > adds',
    );
  });
});
