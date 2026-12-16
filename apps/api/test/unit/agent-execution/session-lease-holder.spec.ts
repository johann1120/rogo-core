// The lease holder (_plans/mvp-rework/01-session-resume.md, step 5, Decision 1): one drive's hold
// on a session key, on the in-memory lease store, with REAL leashed children for the cases where
// the lease's loss must reach a process. Timings are short and every wait a bounded poll.
//
//   - a zero-row renewal → `lost` aborts with `SessionLeaseLostError` and the group is killed
//   - renewals that error past the grant → the child is killed before the store's row expires
//   - the release comes only after the child has exited; a lost lease is never released
//   - each failover child of one drive gets every grant
//   - a held key: the acquire waits, then `SessionBusyError`; a database error fails closed
//   - an EXPIRED takeover runs the settle check; refused, the lease is expired again (never
//     released) and the acquire tries again
//   - `assertHeld` throws once another holder took the key

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { SessionLeaseTimings } from '../../../src/agent-execution/core/domain/session-lease.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { SessionLeaseLostError } from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import {
  type LeashedProcess,
  spawnLeashed,
} from '../../../src/agent-execution/infrastructure/agents/harnesses/leash/leashed-spawn.js';
import {
  acquireSessionLease,
  type SessionLeaseHolder,
} from '../../../src/agent-execution/infrastructure/agents/sessions/SessionLeaseHolder.js';
import { SessionBusyError } from '../../../src/agent-execution/infrastructure/agents/sessions/session-errors.js';
import {
  FAKE_HARNESS_SCRIPT,
  isAlive,
  killAll,
  notedPids,
  within,
} from '../../_helpers/leash/fake-harness.js';

const TIMINGS: SessionLeaseTimings = {
  ttlMs: 1500,
  renewMs: 150,
  grantMs: 600,
  ladderMs: 300,
  acquireWaitMs: 2000,
  hostedOpenWaitMs: 500,
  acquirePollMs: 100,
  takeoverSettleMs: 200,
};

const noop = (): undefined => undefined;
const warnings: { obj: unknown; msg: string }[] = [];
const logger = {
  info: noop,
  debug: noop,
  warn: (obj: unknown, msg: string) => {
    warnings.push({ obj, msg });
  },
} as unknown as Logger;

let dir: string;
let pidFile: string;
let store: InMemorySessionLeaseStore;
const holders: SessionLeaseHolder[] = [];
const leashes: number[] = [];

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'lease-holder-'));
  pidFile = path.join(dir, 'pids');
  store = new InMemorySessionLeaseStore();
  warnings.length = 0;
});

afterEach(async () => {
  for (const held of holders) await held.expireNow();
  holders.length = 0;
  const { harness, descendant } = notedPids(pidFile);
  killAll([...harness, ...descendant, ...leashes]);
  leashes.length = 0;
  await rm(dir, { recursive: true, force: true });
});

async function acquire(
  key = 'step:k',
  extra: Partial<Parameters<typeof acquireSessionLease>[1]> = {},
): Promise<SessionLeaseHolder> {
  const held = await acquireSessionLease(key, {
    store,
    holder: 'worker:host:boot:run',
    logger,
    timings: TIMINGS,
    ...extra,
  });
  holders.push(held);
  return held;
}

function child(held: SessionLeaseHolder, env: Record<string, string> = {}): LeashedProcess {
  const proc = spawnLeashed(process.execPath, ['-e', FAKE_HARNESS_SCRIPT], {
    env: { PATH: process.env['PATH'], FAKE_HARNESS_PIDS: pidFile, ...env },
    leash: held,
  });
  if (proc.pid !== undefined) leashes.push(proc.pid);
  return proc;
}

async function harnesses(count: number): Promise<number[]> {
  await within(
    5000,
    `${String(count)} harnesses started`,
    () => notedPids(pidFile).harness.length >= count,
  );
  return notedPids(pidFile).harness;
}

describe('the session lease holder', () => {
  it('renews while it holds the key, moving the row’s expiry', async () => {
    const held = await acquire();
    expect(held.epoch).toBe(1);
    expect(held.takeover).toBe('fresh');
    const first = store.rows.get('step:k')?.expiresAt ?? 0;
    await within(
      2000,
      'a renewal landed',
      () => (store.rows.get('step:k')?.expiresAt ?? 0) > first,
    );
    expect(held.lost.aborted).toBe(false);
    await held.assertHeld();
  });

  it('a zero-row renewal is a lost lease: `lost` aborts and the child’s group is killed', async () => {
    const held = await acquire();
    child(held, { FAKE_HARNESS_DESCENDANT: 'stay' });
    const [harness] = await harnesses(1);
    await within(5000, 'the descendant started', () => notedPids(pidFile).descendant.length > 0);
    const [desc] = notedPids(pidFile).descendant;
    store.failNext('renew', 'zero_rows');
    await within(2000, 'the lease was lost', () => held.lost.aborted);
    expect(held.lost.reason).toBeInstanceOf(SessionLeaseLostError);
    expect((held.lost.reason as Error).message).toContain('zero_rows');
    await within(
      TIMINGS.ladderMs + 1500,
      'the group died',
      () => !isAlive(Number(harness)) && !isAlive(Number(desc)),
    );
    expect(warnings.some((w) => w.msg === 'session.lease_lost')).toBe(true);
  });

  it('renewals that error past the grant: the child is dead before the store’s row expires', async () => {
    const held = await acquire();
    child(held);
    const [harness] = await harnesses(1);
    // Let one good renewal land, then the database goes away.
    const first = store.rows.get('step:k')?.expiresAt ?? 0;
    await within(
      2000,
      'a renewal landed',
      () => (store.rows.get('step:k')?.expiresAt ?? 0) > first,
    );
    store.failAll('renew', new Error('database down'));
    const expiresAt = store.rows.get('step:k')?.expiresAt ?? 0;
    await within(
      TIMINGS.grantMs + TIMINGS.ladderMs + 1500,
      'the harness died',
      () => !isAlive(Number(harness)),
    );
    const diedAt = Date.now();
    expect(diedAt).toBeLessThan(expiresAt);
    expect(held.lost.aborted).toBe(true);
    expect((held.lost.reason as Error).message).toContain('deadline');
    expect(warnings.some((w) => w.msg === 'session.lease.renew_failed')).toBe(true);
  });

  it('releases only after the child has exited', async () => {
    const held = await acquire();
    const proc = child(held, { FAKE_HARNESS_IGNORE_TERM: '1' });
    const [harness] = await harnesses(1);
    // The release call is checked at the moment it reaches the store.
    const release = store.release.bind(store);
    let aliveAtRelease: boolean | undefined;
    store.release = (key, epoch) => {
      aliveAtRelease = isAlive(Number(harness));
      return release(key, epoch);
    };
    proc.kill('SIGTERM');
    const released = await held.release();
    expect(released).toBe(true);
    expect(aliveAtRelease).toBe(false);
    expect(store.rows.get('step:k')?.releasedAt).not.toBeNull();
  });

  it('a lost lease is never released: it is left to expire', async () => {
    const held = await acquire();
    store.failNext('renew', 'zero_rows');
    await within(2000, 'the lease was lost', () => held.lost.aborted);
    expect(await held.release()).toBe(false);
    expect(store.calls.some((c) => c.op === 'release')).toBe(false);
    expect(store.rows.get('step:k')?.releasedAt).toBeNull();
  });

  it('each failover child of one drive gets every grant', async () => {
    const held = await acquire();
    const one = child(held);
    // The second child of the drive, as a failover starts it, later.
    await harnesses(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    const two = child(held);
    const [a, b] = await harnesses(2);
    // Alive well past several grants: only the renewals' grants keep them so.
    await new Promise((resolve) => setTimeout(resolve, TIMINGS.grantMs * 3));
    expect(isAlive(Number(a))).toBe(true);
    expect(isAlive(Number(b))).toBe(true);
    // And both die once the grants stop.
    store.failAll('renew', new Error('database down'));
    await within(
      TIMINGS.grantMs + TIMINGS.ladderMs + 1500,
      'both died',
      () => !isAlive(Number(a)) && !isAlive(Number(b)),
    );
    await Promise.all([one.exited, two.exited]);
  });

  it('a held key: the acquire waits, then refuses with SessionBusyError', async () => {
    await acquire();
    const started = Date.now();
    await expect(acquire('step:k', { waitMs: 300 })).rejects.toBeInstanceOf(SessionBusyError);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
    expect(store.calls.filter((c) => c.op === 'acquire').length).toBeGreaterThan(2);
  });

  it('a held key freed during the wait is taken, as a released takeover', async () => {
    const first = await acquire();
    setTimeout(() => {
      void first.release();
    }, 150);
    const second = await acquire('step:k', { waitMs: 1500 });
    expect(second.epoch).toBe(2);
    expect(second.takeover).toBe('released');
  });

  it('a database error at the acquire fails closed', async () => {
    store.failNext('acquire', new Error('database down'));
    await expect(acquire()).rejects.toThrow('database down');
  });

  it('an expired takeover runs the settle check; refused, the lease expires again and the acquire retries', async () => {
    const first = await acquire();
    store.failAll('renew', new Error('database down'));
    await within(TIMINGS.grantMs + 500, 'the first holder lost', () => first.lost.aborted);
    await within(
      TIMINGS.ttlMs + 500,
      'the row expired',
      () => (store.rows.get('step:k')?.expiresAt ?? Infinity) < Date.now(),
    );
    store.heal('renew');
    const settles: string[] = [];
    const second = await acquire('step:k', {
      waitMs: 3000,
      settle: (grant) => {
        settles.push(grant.takeover);
        // Refused once (the transcript moved), then settled.
        return Promise.resolve(settles.length > 1);
      },
    });
    expect(settles).toEqual(['expired', 'expired']);
    expect(second.takeover).toBe('expired');
    // The refused take was expired, never released, so the retry still counted as expired.
    expect(second.epoch).toBe(3);
    expect(warnings.some((w) => w.msg === 'session.takeover.transcript_moving')).toBe(true);
  });

  it('assertHeld throws once another holder took the key', async () => {
    const first = await acquire();
    store.failAll('renew', new Error('database down'));
    await within(TIMINGS.grantMs + 500, 'lost', () => first.lost.aborted);
    await within(
      TIMINGS.ttlMs + 500,
      'expired',
      () => (store.rows.get('step:k')?.expiresAt ?? Infinity) < Date.now(),
    );
    store.heal('renew');
    const second = await acquire();
    await expect(first.assertHeld()).rejects.toBeInstanceOf(SessionLeaseLostError);
    await second.assertHeld();
    // The old epoch's release changes nothing.
    expect(await store.release('step:k', first.epoch)).toBe(false);
  });
});
