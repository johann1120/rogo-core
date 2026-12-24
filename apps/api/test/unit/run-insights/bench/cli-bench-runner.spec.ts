// The bench runner (post-deploy-bench 3.1, 3.4) on a fake child: its environment from a
// develop-like one, idempotent start, one run per stack (a second queued), giving way to a cr:test
// run, the child's protocol lines onto the row, a refusal and a lost child, cancel by owned ids and
// the process group, and boot reconciliation.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { benchLine } from '../../../../src/run-insights/core/bench/framework/protocol.js';
import { InMemoryBenchRunStore } from '../../../../src/run-insights/core/bench/runs/__fakes__/InMemoryBenchRunStore.js';
import {
  type BenchChild,
  benchArgv,
  benchChildEnv,
  CliBenchRunner,
  defaultLabel,
  type SpawnBench,
} from '../../../../src/run-insights/infrastructure/bench/CliBenchRunner.js';
import {
  type BenchProcesses,
  busyReasonOf,
} from '../../../../src/run-insights/infrastructure/bench/processes.js';

class FakeChild implements BenchChild {
  private takes: ((text: string) => void)[] = [];
  private dones: ((code: number | null) => void)[] = [];
  constructor(readonly pid: number) {}
  onOutput(take: (text: string) => void): void {
    this.takes.push(take);
  }
  onExit(done: (code: number | null) => void): void {
    this.dones.push(done);
  }
  say(text: string): void {
    for (const take of this.takes) take(text);
  }
  exit(code: number | null): void {
    for (const done of this.dones) done(code);
  }
}

interface Spawned {
  command: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  child: FakeChild;
}

const flush = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

let dir: string;
let store: InMemoryBenchRunStore;
let spawned: Spawned[];
let signals: { pgid: number; signal: string }[];
let commands: Map<number, string>;
let busy: string | null;
let cancelledCrs: string[];
let cancelledIntakes: string[];
let logged: string[];

function runner(): CliBenchRunner {
  let nextPid = 100;
  const spawn: SpawnBench = (args) => {
    nextPid += 1;
    const child = new FakeChild(nextPid);
    spawned.push({ ...args, child });
    return child;
  };
  const processes: BenchProcesses = {
    list: () => Promise.resolve(new Map(commands)),
    commandOf: (pid) => Promise.resolve(commands.get(pid) ?? null),
    signalGroup: (pgid, signal) => {
      signals.push({ pgid, signal });
      const child = spawned.find((s) => s.child.pid === pgid)?.child;
      // A SIGTERM ends the fake child, as the CLI's handler does.
      if (child !== undefined && signal === 'SIGTERM')
        setImmediate(() => {
          child.exit(143);
        });
      return true;
    },
  };
  return new CliBenchRunner({
    store,
    reports: {
      read: (runId) =>
        Promise.resolve({ comparisonKey: `key-${runId}`, verdict: { reference: null } }),
      readMarkdown: () => Promise.resolve('# report'),
    },
    owned: {
      cancelChangeRequest: (crId) => {
        cancelledCrs.push(crId);
        return Promise.resolve();
      },
      cancelIntake: (intakeId) => {
        cancelledIntakes.push(intakeId);
        return Promise.resolve();
      },
    },
    processes,
    probe: () => ({ busy: () => Promise.resolve(busy) }),
    spawn,
    stack: 'develop',
    apiDir: '/app/apps/api',
    storeRoot: dir,
    // A develop-like container env: its ROGO_API_URL is the box's address, wrong in here.
    childEnv: (runId) =>
      benchChildEnv(
        {
          ROGO_API_URL: 'http://127.0.0.1:34500',
          NODE_OPTIONS: '--inspect=0.0.0.0:9229',
          DATABASE_URL: 'postgresql://rogo@postgres/rogo_develop',
          ROGO_BENCH_OUT: '/somewhere',
        },
        { port: 4500, dataDir: '/data/rogo', runId },
      ),
    logger: {
      info: (_fields: unknown, message?: string) => {
        logged.push(message ?? '');
      },
      warn: (_fields: unknown, message?: string) => {
        logged.push(message ?? '');
      },
      error: (_fields: unknown, message?: string) => {
        logged.push(message ?? '');
      },
    } as never,
    retryMs: 60_000,
    graceMs: 50,
  });
}

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bench-runner-'));
  store = new InMemoryBenchRunStore();
  spawned = [];
  signals = [];
  commands = new Map();
  busy = null;
  cancelledCrs = [];
  cancelledIntakes = [];
  logged = [];
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const START = {
  suite: 'design',
  idempotencyKey: 'admin:develop:build-7',
  sha: 'abcdef1234567890',
  buildId: 'build-7',
  digests: { api: 'sha256:a', worker: 'sha256:w' },
};

describe('start', () => {
  it('runs the CLI by path from the api folder, its environment set explicitly', async () => {
    const bench = runner();
    const { run, created } = await bench.start(START);
    expect(created).toBe(true);
    expect(run.status).toBe('running');
    expect(run.label).toBe('post-deploy-abcdef123456');
    const [one] = spawned;
    expect(one?.command).toBe(process.execPath);
    expect(one?.cwd).toBe('/app/apps/api');
    expect(one?.argv).toEqual([
      '--import',
      'tsx',
      'scripts/design-bench.ts',
      '--label',
      'post-deploy-abcdef123456',
      '--run-id',
      run.id,
      '--stack',
      'develop',
      '--store',
      dir,
      '--sha',
      'abcdef1234567890',
      '--build-id',
      'build-7',
      '--digest',
      'api=sha256:a',
      '--digest',
      'worker=sha256:w',
    ]);
    expect(one?.env['ROGO_API_URL']).toBe('http://127.0.0.1:4500/api');
    expect(one?.env['NODE_OPTIONS']).toBe('');
    expect(one?.env['DATA_DIR']).toBe('/data/rogo');
    expect(one?.env['ROGO_BENCH_RUN_ID']).toBe(run.id);
    expect(one?.env['DATABASE_URL']).toBe('postgresql://rogo@postgres/rogo_develop');
    expect(one?.env).not.toHaveProperty('ROGO_BENCH_OUT');
  });

  it('answers the first run on a repeated key (a lost response retried), and runs it once', async () => {
    const bench = runner();
    const first = await bench.start(START);
    const again = await bench.start(START);
    expect(again.created).toBe(false);
    expect(again.run.id).toBe(first.run.id);
    expect(spawned).toHaveLength(1);
  });

  it('refuses a suite it does not run', async () => {
    await expect(runner().start({ ...START, suite: 'nope' })).rejects.toThrow(/no bench suite/);
  });

  it('runs one at a time: a second waits queued and starts when the first ends', async () => {
    const bench = runner();
    const first = await bench.start(START);
    const second = await bench.start({ ...START, idempotencyKey: 'mcp:2' });
    expect(second.run.status).toBe('queued');
    expect(spawned).toHaveLength(1);
    spawned[0]?.child.say(
      `${benchLine({ event: 'verdict', runId: first.run.id, verdict: 'green', decidedBy: 'all-rules', reason: 'ok' })}\n`,
    );
    spawned[0]?.child.exit(0);
    await flush();
    expect((await bench.get(first.run.id))?.status).toBe('done');
    expect((await bench.get(second.run.id))?.status).toBe('running');
    expect(spawned).toHaveLength(2);
  });

  it('gives way to a cr:test run: stays queued with why, and starts once the stack is free', async () => {
    busy = 'a cr:test run is going (pid 42)';
    const bench = runner();
    const { run } = await bench.start(START);
    expect(run.status).toBe('queued');
    expect(run.reason).toBe('waits: a cr:test run is going (pid 42)');
    expect(spawned).toHaveLength(0);
    busy = null;
    await bench.pump();
    expect((await bench.get(run.id))?.status).toBe('running');
    bench.close();
  });
});

describe('the child', () => {
  it('stores the CRs and intakes it announces as they come, and the verdict it prints', async () => {
    const bench = runner();
    const { run } = await bench.start(START);
    const child = spawned[0]?.child;
    // Split across chunks, and noise between the protocol lines.
    child?.say(
      `starting\n${benchLine({ event: 'intake', runId: run.id, scenario: 'r/a', intakeId: 'in-1' })}\nROGO-BENCH {"event":"cr","runId":"${run.id}",`,
    );
    child?.say(`"scenario":"r/a","crId":"cr-1","crNumber":5}\n`);
    child?.say(
      `${benchLine({ event: 'cr', runId: 'another-run', scenario: 'r/a', crId: 'cr-x', crNumber: 6 })}\n`,
    );
    await flush();
    let row = await bench.get(run.id);
    expect(row?.crIds).toEqual(['cr-1']);
    expect(row?.intakeIds).toEqual(['in-1']);
    child?.say(
      `${benchLine({ event: 'report', runId: run.id, json: '/d/r.json', markdown: '/d/r.md' })}\n`,
    );
    child?.say(
      `${benchLine({ event: 'verdict', runId: run.id, verdict: 'red', decidedBy: 'rule:cost', reason: 'cost +40 %' })}\n`,
    );
    child?.exit(1);
    await flush();
    row = await bench.get(run.id);
    expect(row).toMatchObject({
      status: 'done',
      verdict: 'red',
      decidedBy: 'rule:cost',
      reason: 'cost +40 %',
    });
    expect(store.rows.get(run.id)).toMatchObject({
      reportJson: '/d/r.json',
      comparisonKey: `key-${run.id}`,
      pid: null,
    });
    expect(cancelledCrs).toEqual([]);
  });

  it('a refusal before the run (exit 2) is an error naming the refusal', async () => {
    const bench = runner();
    const { run } = await bench.start({ ...START, profile: 'nope' });
    expect(spawned[0]?.argv.slice(-2)).toEqual(['--models', 'nope']);
    spawned[0]?.child.say('design-bench: no model profile nope in the bench config\n');
    spawned[0]?.child.exit(2);
    await flush();
    expect(await bench.get(run.id)).toMatchObject({
      status: 'error',
      verdict: 'error',
      reason: 'refused before the run: design-bench: no model profile nope in the bench config',
    });
    expect(logged).toContain('bench.run.error');
  });

  it('a child that dies without a verdict is an error, and what it made is cancelled', async () => {
    const bench = runner();
    const { run } = await bench.start(START);
    spawned[0]?.child.say(
      `${benchLine({ event: 'cr', runId: run.id, scenario: 'r/a', crId: 'cr-9', crNumber: 9 })}\n`,
    );
    spawned[0]?.child.exit(null);
    await flush();
    expect((await bench.get(run.id))?.status).toBe('error');
    expect(cancelledCrs).toEqual(['cr-9']);
  });
});

describe('cancel', () => {
  it('stops its process group, then cancels exactly the CRs and intakes it made', async () => {
    const bench = runner();
    const { run } = await bench.start(START);
    spawned[0]?.child.say(
      [
        benchLine({ event: 'intake', runId: run.id, scenario: 'r/a', intakeId: 'in-1' }),
        benchLine({ event: 'cr', runId: run.id, scenario: 'r/a', crId: 'cr-1', crNumber: 1 }),
        '',
      ].join('\n'),
    );
    await flush();
    const cancelled = await bench.cancel(run.id, 'superseded');
    expect(signals).toEqual([{ pgid: spawned[0]?.child.pid, signal: 'SIGTERM' }]);
    expect(cancelled).toMatchObject({
      status: 'superseded',
      verdict: 'skipped',
      decidedBy: 'cause:superseded',
    });
    expect(cancelledCrs).toEqual(['cr-1']);
    expect(cancelledIntakes).toEqual(['in-1']);
    // Idempotent on a finished run: nothing is signalled or cancelled again.
    const again = await bench.cancel(run.id, 'cancelled');
    expect(again?.status).toBe('superseded');
    expect(signals).toHaveLength(1);
    expect(cancelledCrs).toEqual(['cr-1']);
  });

  it('kills the group when it outlives the grace', async () => {
    const bench = runner();
    const { run } = await bench.start(START);
    const pid = spawned[0]?.child.pid ?? 0;
    // This child ignores SIGTERM.
    spawned[0] = { ...spawned[0], child: new FakeChild(-1) } as Spawned;
    await bench.cancel(run.id, 'cancelled');
    expect(signals.map((s) => s.signal)).toEqual(['SIGTERM', 'SIGKILL']);
    expect(signals.every((s) => s.pgid === pid)).toBe(true);
  });

  it('cancels a queued run without starting it', async () => {
    const bench = runner();
    await bench.start(START);
    const { run } = await bench.start({ ...START, idempotencyKey: 'k2' });
    const cancelled = await bench.cancel(run.id, 'cancelled');
    expect(cancelled?.status).toBe('cancelled');
    expect(spawned).toHaveLength(1);
  });

  it('answers null for no such run', async () => {
    expect(await runner().cancel('bench-none', 'cancelled')).toBeNull();
  });
});

describe('reconcile at boot', () => {
  it('ends every open row api restarted, stops a living orphan that names the run, cancels its work', async () => {
    const { row: running } = await store.insert({
      id: 'bench-a',
      idempotencyKey: 'a',
      stack: 'develop',
      suite: 'design',
      sha: null,
      buildId: null,
      digests: {},
      profile: null,
      label: 'a',
      requiredBy: 'admin',
    });
    await store.update(running.id, { status: 'running', pid: 77 });
    await store.addOwned(running.id, { crId: 'cr-a', intakeId: 'in-a' });
    const { row: other } = await store.insert({
      id: 'bench-b',
      idempotencyKey: 'b',
      stack: 'develop',
      suite: 'design',
      sha: null,
      buildId: null,
      digests: {},
      profile: null,
      label: 'b',
      requiredBy: 'admin',
    });
    await store.update(other.id, { status: 'running', pid: 88 });
    await store.insert({
      id: 'bench-c',
      idempotencyKey: 'c',
      stack: 'develop',
      suite: 'design',
      sha: null,
      buildId: null,
      digests: {},
      profile: null,
      label: 'c',
      requiredBy: 'mcp',
    });
    commands.set(
      77,
      'node --import tsx scripts/design-bench.ts --label a --run-id bench-a --stack develop',
    );
    // pid 88 is now someone else's process: never signalled.
    commands.set(88, 'postgres: checkpointer');
    const bench = runner();
    expect(await bench.reconcile()).toBe(3);
    expect(signals).toEqual([{ pgid: 77, signal: 'SIGTERM' }]);
    for (const id of ['bench-a', 'bench-b', 'bench-c']) {
      expect(await bench.get(id)).toMatchObject({
        status: 'error',
        verdict: 'error',
        reason: 'api restarted',
      });
    }
    expect(cancelledCrs).toEqual(['cr-a']);
    expect(cancelledIntakes).toEqual(['in-a']);
  });
});

describe('pure parts', () => {
  it('labels a run by the build it measures, else by its id', () => {
    expect(defaultLabel({ suite: 'design', idempotencyKey: 'k' }, 'bench-1')).toBe('bench-1');
    expect(
      defaultLabel({ suite: 'design', idempotencyKey: 'k', sha: '0123456789abcdef' }, 'x'),
    ).toBe('post-deploy-0123456789ab');
  });

  it('passes no flag the row does not name', () => {
    const argv = benchArgv(
      'scripts/design-bench.ts',
      {
        id: 'bench-1',
        label: null,
        stack: 'local',
        sha: null,
        buildId: null,
        digests: {},
        profile: null,
      } as never,
      '/s',
    );
    expect(argv).toEqual([
      '--import',
      'tsx',
      'scripts/design-bench.ts',
      '--label',
      'bench-1',
      '--run-id',
      'bench-1',
      '--stack',
      'local',
      '--store',
      '/s',
    ]);
  });

  it('is busy for a person’s cr:test, cr:drive or design bench, never for its own children', () => {
    const own = new Set([10]);
    expect(
      busyReasonOf(
        new Map([[5, 'node /app/node_modules/.bin/tsx scripts/cr-test.ts --scenario x']]),
        own,
      ),
    ).toBe('a cr:test run is going (pid 5)');
    expect(busyReasonOf(new Map([[6, 'tsx scripts/cr-drive.ts']]), own)).toMatch(/cr:drive/);
    expect(
      busyReasonOf(
        new Map([
          [7, 'node --import tsx scripts/cr-test.ts --from design_triage --bench-run bench-1'],
        ]),
        own,
      ),
    ).toBeNull();
    expect(
      busyReasonOf(
        new Map([[10, 'node --import tsx scripts/design-bench.ts --run-id bench-1']]),
        own,
      ),
    ).toBeNull();
    expect(
      busyReasonOf(new Map([[11, 'tsx scripts/design-bench.ts --label x --run-id bench-9']]), own),
    ).toMatch(/did not start/);
    expect(
      busyReasonOf(new Map([[12, 'tsx scripts/design-bench.ts --compare a b']]), own),
    ).toBeNull();
    expect(busyReasonOf(new Map([[13, 'node dist/src/index.js']]), own)).toBeNull();
  });
});

describe('stable smoke admission', () => {
  it.each([
    ['admin', '1'],
    ['cli', '0'],
    ['mcp', '0'],
  ] as const)('sets the smoke flag for %s', async (requiredBy, flag) => {
    await runner().start({ ...START, requiredBy });
    expect(spawned[0]?.env['ROGO_BENCH_CR_SMOKE']).toBe(flag);
  });
});
