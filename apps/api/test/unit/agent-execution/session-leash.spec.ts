// The leash (_plans/mvp-rework/01-session-resume.md, step 5, Decision 1 layer 2), on REAL child
// processes: `spawnLeashed` starts the leash script, the leash starts a fake harness in a process
// group of its own, and each spec watches pids die. Timings are short (a 300 ms ladder, grants of
// a few hundred ms); every wait is a bounded poll, and every pid a spec saw is SIGKILLed after it.
//
//   - first grant at spawn; no grant after it → the child is dead by grant + ladder
//   - grants keep it alive
//   - fd 3 closed (the driver's end destroyed, or the driver process SIGKILLed) → the ladder
//   - a TERM-ignoring harness and a TERM-ignoring descendant, the driver dead → both dead by the
//     ladder; the leash is alive through its own TERM until it sent the KILL
//   - the harness leader exits with a descendant left behind → the descendant is killed
//   - the driver's kill reaches the whole group
//   - a harness writing 1 MB to stderr does not block
//   - `signal` aborted → the ladder; the lease lost → the ladder
//   - the harness's exit code is the leash's

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SESSION_LEASE_TIMINGS } from '../../../src/agent-execution/core/domain/session-lease.js';
import { leashedClaudeSpawn } from '../../../src/agent-execution/infrastructure/agents/harnesses/claude-code/leashed-spawn.js';
import { LEASH_SCRIPT } from '../../../src/agent-execution/infrastructure/agents/harnesses/leash/leash-script.js';
import {
  type LeashedProcess,
  type LeashedSpawnOptions,
  spawnLeashed,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/leash/leashed-spawn.js';
import {
  FAKE_HARNESS_SCRIPT,
  isAlive,
  killAll,
  notedPids,
  within,
} from '../../_helpers/leash/fake-harness.js';

const LADDER_MS = 300;

let dir: string;
let pidFile: string;
const seen: number[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'leash-'));
  pidFile = path.join(dir, 'pids');
});

afterEach(async () => {
  const { harness, descendant } = notedPids(pidFile);
  killAll([...harness, ...descendant, ...seen]);
  seen.length = 0;
  await rm(dir, { recursive: true, force: true });
});

// A lease as the leash sees it: a grant now, later grants on demand, a `lost` to fire.
function fakeLease(firstGrantMs: number) {
  const controller = new AbortController();
  const listeners = new Set<(ms: number) => void>();
  const children: Promise<unknown>[] = [];
  return {
    lost: controller.signal,
    timings: { ...SESSION_LEASE_TIMINGS, ladderMs: LADDER_MS },
    currentGrantMs: () => firstGrantMs,
    onGrant: (listener: (ms: number) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    adopt: (exited: Promise<unknown>) => {
      children.push(exited);
    },
    grant: (ms: number) => {
      for (const listener of listeners) listener(ms);
    },
    lose: () => {
      controller.abort(new Error('lost'));
    },
    children,
  };
}

function harnessEnv(extra: Record<string, string> = {}): Record<string, string | undefined> {
  return { PATH: process.env['PATH'], FAKE_HARNESS_PIDS: pidFile, ...extra };
}

function leashed(
  lease: ReturnType<typeof fakeLease>,
  env: Record<string, string | undefined>,
  options: Partial<LeashedSpawnOptions> = {},
): LeashedProcess {
  const proc = spawnLeashed(process.execPath, ['-e', FAKE_HARNESS_SCRIPT], {
    env,
    leash: lease,
    ...options,
  });
  if (proc.pid !== undefined) seen.push(proc.pid);
  return proc;
}

async function harnessStarted(descendants = 0): Promise<{ harness: number; descendant: number[] }> {
  await within(5000, 'the harness started', () => {
    const noted = notedPids(pidFile);
    return noted.harness.length > 0 && noted.descendant.length >= descendants;
  });
  const noted = notedPids(pidFile);
  return { harness: Number(noted.harness[0]), descendant: noted.descendant };
}

function exitOf(proc: LeashedProcess): Promise<{ code: number | null; signal: string | null }> {
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve({ code: proc.exitCode, signal: proc.signalCode });
  }
  return new Promise((resolve) => {
    proc.once('exit', (code, signal) => {
      resolve({ code, signal });
    });
  });
}

describe('the leash', () => {
  it('kills the harness when its first grant (given at spawn) runs out with no other', async () => {
    const lease = fakeLease(400);
    const proc = leashed(lease, harnessEnv());
    const { harness } = await harnessStarted();
    expect(isAlive(harness)).toBe(true);
    // Dead by the grant plus the ladder (a TERM-respecting harness dies on the TERM).
    await within(400 + LADDER_MS + 1500, 'the harness died', () => !isAlive(harness));
    await exitOf(proc);
    expect(lease.children).toHaveLength(1);
  });

  it('keeps the harness alive while grants keep coming, and adopts it until it exits', async () => {
    const lease = fakeLease(300);
    const proc = leashed(lease, harnessEnv());
    const { harness } = await harnessStarted();
    const granting = setInterval(() => {
      lease.grant(300);
    }, 100);
    try {
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(isAlive(harness)).toBe(true);
    } finally {
      clearInterval(granting);
    }
    let adoptedEnded = false;
    void Promise.all(lease.children).then(() => {
      adoptedEnded = true;
    });
    expect(adoptedEnded).toBe(false);
    await within(
      300 + LADDER_MS + 1500,
      'the harness died once grants stopped',
      () => !isAlive(harness),
    );
    await exitOf(proc);
    await within(1000, 'the adopted exit resolved', () => adoptedEnded);
  });

  it('runs the ladder when the driver end of fd 3 closes', async () => {
    // Spawned by hand, as `spawnLeashed` does, so the spec can close the driver's end itself.
    const child = spawn(
      process.execPath,
      [
        '-e',
        LEASH_SCRIPT,
        '--',
        String(LADDER_MS),
        '60000',
        process.execPath,
        '-e',
        FAKE_HARNESS_SCRIPT,
      ],
      { env: harnessEnv(), stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
    );
    if (child.pid !== undefined) seen.push(child.pid);
    child.stderr.resume();
    child.stdout.resume();
    const { harness } = await harnessStarted();
    const control = child.stdio[3] as NodeJS.WritableStream & { destroy(): void };
    control.destroy();
    const took = await within(1000, 'the harness died', () => !isAlive(harness));
    expect(took).toBeLessThan(1000);
  });

  it('a TERM-ignoring harness and a TERM-ignoring descendant both die by the ladder when the driver dies', async () => {
    // A real driver process, SIGKILLed: its end of fd 3 closes with it.
    const driverBody = String.raw`
      const { spawn } = require('node:child_process');
      const fs = require('node:fs');
      const leash = spawn(process.execPath, ['-e', process.env.LEASH, '--', '${String(LADDER_MS)}', '60000', process.execPath, '-e', process.env.HARNESS], {
        stdio: ['pipe', 'ignore', 'ignore', 'pipe'], env: process.env,
      });
      fs.appendFileSync(process.env.FAKE_HARNESS_PIDS, 'leash:' + leash.pid + '\n');
      setInterval(() => {}, 1000);
    `;
    const driver = spawn(process.execPath, ['-e', driverBody], {
      env: {
        ...harnessEnv({ FAKE_HARNESS_IGNORE_TERM: '1', FAKE_HARNESS_DESCENDANT: 'ignore_term' }),
        LEASH: LEASH_SCRIPT,
        HARNESS: FAKE_HARNESS_SCRIPT,
      },
      stdio: 'ignore',
    });
    if (driver.pid !== undefined) seen.push(driver.pid);
    const { harness, descendant } = await harnessStarted(1);
    const desc = Number(descendant[0]);
    const leashPid = await leashPidOf();
    seen.push(leashPid);

    driver.kill('SIGKILL');
    // TERM first: both ignore it, so both are still alive inside the ladder, and so is the leash.
    await new Promise((resolve) => setTimeout(resolve, LADDER_MS / 2));
    expect(isAlive(harness)).toBe(true);
    expect(isAlive(desc)).toBe(true);
    expect(isAlive(leashPid)).toBe(true);
    // Then the KILL, to the whole group.
    await within(
      LADDER_MS + 1500,
      'the harness and its descendant died',
      () => !isAlive(harness) && !isAlive(desc),
    );
    await within(1500, 'the leash exited', () => !isAlive(leashPid));
  });

  it('is alive through its own TERM until it has sent the KILL', async () => {
    const lease = fakeLease(60_000);
    const proc = leashed(lease, harnessEnv({ FAKE_HARNESS_IGNORE_TERM: '1' }));
    const { harness } = await harnessStarted();
    const leashPid = Number(proc.pid);
    process.kill(leashPid, 'SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, LADDER_MS / 2));
    expect(isAlive(leashPid)).toBe(true);
    expect(isAlive(harness)).toBe(true);
    const exit = await exitOf(proc);
    expect(isAlive(harness)).toBe(false);
    // The harness died by the KILL, and the leash exits as it did.
    expect(exit.signal).toBe('SIGKILL');
  });

  it('kills a descendant the harness leader left behind when the leader exits', async () => {
    const lease = fakeLease(60_000);
    const proc = leashed(
      lease,
      harnessEnv({ FAKE_HARNESS_DESCENDANT: 'ignore_term', FAKE_HARNESS_LEADER_EXIT: '1' }),
    );
    const { descendant } = await harnessStarted(1);
    const desc = Number(descendant[0]);
    const exit = await exitOf(proc);
    expect(exit.code).toBe(0);
    await within(1500, 'the left-behind descendant died', () => !isAlive(desc));
  });

  it('the driver’s kill reaches the whole group', async () => {
    const lease = fakeLease(60_000);
    const proc = leashed(lease, harnessEnv({ FAKE_HARNESS_DESCENDANT: 'stay' }));
    const { harness, descendant } = await harnessStarted(1);
    const desc = Number(descendant[0]);
    expect(proc.kill('SIGTERM')).toBe(true);
    await within(LADDER_MS + 1500, 'the group died', () => !isAlive(harness) && !isAlive(desc));
    await exitOf(proc);
  });

  it('the driver’s SIGKILL is the KILL at once, to the group, not to the leash alone', async () => {
    const lease = fakeLease(60_000);
    const proc = leashed(
      lease,
      harnessEnv({ FAKE_HARNESS_IGNORE_TERM: '1', FAKE_HARNESS_DESCENDANT: 'ignore_term' }),
    );
    const { harness, descendant } = await harnessStarted(1);
    const desc = Number(descendant[0]);
    proc.kill('SIGKILL');
    const took = await within(1500, 'the group died', () => !isAlive(harness) && !isAlive(desc));
    // No TERM first: well inside the ladder.
    expect(took).toBeLessThan(LADDER_MS + 200);
    await exitOf(proc);
  });

  it('a harness writing 1 MB to stderr does not block: the driver drains it', async () => {
    const lease = fakeLease(60_000);
    const lines: string[] = [];
    const proc = leashed(lease, harnessEnv({ FAKE_HARNESS_STDERR_BYTES: String(1024 * 1024) }), {
      onStderr: (line) => {
        lines.push(line);
      },
    });
    const exit = await Promise.race([
      exitOf(proc),
      new Promise<'stuck'>((resolve) =>
        setTimeout(() => {
          resolve('stuck');
        }, 10_000),
      ),
    ]);
    expect(exit).toEqual({ code: 0, signal: null });
    expect(lines.length).toBeGreaterThanOrEqual(1024);
  });

  it('an aborted signal runs the ladder', async () => {
    const lease = fakeLease(60_000);
    const abort = new AbortController();
    const proc = leashed(lease, harnessEnv({ FAKE_HARNESS_IGNORE_TERM: '1' }), {
      signal: abort.signal,
    });
    const { harness } = await harnessStarted();
    abort.abort();
    await new Promise((resolve) => setTimeout(resolve, LADDER_MS / 2));
    expect(isAlive(harness)).toBe(true);
    await within(LADDER_MS + 1500, 'the harness died by the KILL', () => !isAlive(harness));
    await exitOf(proc);
  });

  it('a lost lease runs the ladder', async () => {
    const lease = fakeLease(60_000);
    const proc = leashed(lease, harnessEnv());
    const { harness } = await harnessStarted();
    lease.lose();
    await within(LADDER_MS + 1500, 'the harness died', () => !isAlive(harness));
    expect(await exitOf(proc)).toMatchObject({ code: null });
  });

  it('is Claude’s spawnClaudeCodeProcess: the SDK’s forwarded signal runs the ladder, stderr and the exit go to the callbacks', async () => {
    const lease = fakeLease(60_000);
    const abort = new AbortController();
    const lines: string[] = [];
    const exits: { code: number | null; signal: NodeJS.Signals | null }[] = [];
    const spawnClaude = leashedClaudeSpawn(
      {
        ...lease,
        key: 'step:k',
        epoch: 1,
        takeover: 'fresh',
        assertHeld: () => Promise.resolve(),
      },
      (line) => {
        lines.push(line);
      },
      (code, signal) => {
        exits.push({ code, signal });
      },
    );
    const proc = spawnClaude({
      command: process.execPath,
      args: ['-e', FAKE_HARNESS_SCRIPT],
      env: harnessEnv({ FAKE_HARNESS_IGNORE_TERM: '1' }),
      signal: abort.signal,
    });
    const { harness } = await harnessStarted();
    expect(proc.killed).toBe(false);
    expect(proc.exitCode).toBeNull();
    abort.abort();
    await within(LADDER_MS + 1500, 'the harness died by the ladder', () => !isAlive(harness));
    const exit = await new Promise<NodeJS.Signals | null>((resolve) => {
      if (proc.signalCode != null || proc.exitCode !== null) resolve(proc.signalCode ?? null);
      else
        proc.once('exit', (_code, signal) => {
          resolve(signal);
        });
    });
    expect(exit).toBe('SIGKILL');
    expect(lines.some((line) => line.startsWith('rogo-leash: term'))).toBe(true);
    // The drive hears the exit too, to log it with the stderr tail (failure-logging 4.1).
    await within(1000, 'the exit reached the callback', () => exits.length === 1);
    expect(exits).toEqual([{ code: null, signal: 'SIGKILL' }]);
  });

  it('exits with the harness’s exit code', async () => {
    const lease = fakeLease(60_000);
    const proc = leashed(
      lease,
      harnessEnv({ FAKE_HARNESS_EXIT_AFTER: '50', FAKE_HARNESS_EXIT_CODE: '7' }),
    );
    expect(await exitOf(proc)).toEqual({ code: 7, signal: null });
  });
});

async function leashPidOf(): Promise<number> {
  const { readFileSync } = await import('node:fs');
  let found: number | undefined;
  await within(5000, 'the driver noted its leash', () => {
    const line = readFileSync(pidFile, 'utf8')
      .split('\n')
      .find((l) => l.startsWith('leash:'));
    found = line === undefined ? undefined : Number(line.split(':')[1]);
    return found !== undefined;
  });
  return Number(found);
}
