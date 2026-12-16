// Hosted sessions on the session lease (_plans/mvp-rework/01-session-resume.md, step 6; Decisions
// 1, 2, 3 and 7; intended baseline changes 1, 3, 6 and 8), on the fake runner, the in-memory
// anchor store and ONE in-memory lease store shared by two hosts — two api processes.
//
//   - an open holds the key's lease, and the anchor is on the row before the session is handed
//     back (written before the first prompt)
//   - a second process's open waits, then `SessionBusyError`; the same process's re-open fails at
//     `assertCanOpen` at once, before any acquire
//   - a stored tuple that does not match starts fresh; a row from before the tuple resumes
//   - a database error refuses the open, and the lease goes with it
//   - the api's shutdown parks every session (`interrupted`) and releases its lease; the next
//     boot's `recover` tells the feature, once
//   - Cancel's forget clears the anchor under its own acquire, and the next open starts over
//   - `recover` leaves alone a row another live process holds, and parks this api's abandoned one
//   - a lost lease ends the session; nothing more is written for it

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { featureSessionKey } from '../../../src/agent-execution/core/domain/session-key.js';
import type { SessionLeaseTimings } from '../../../src/agent-execution/core/domain/session-lease.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type { OpenHostedSessionInput } from '../../../src/agent-execution/core/ports/SessionHost.port.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  SessionAlreadyOpenError,
  SessionBusyError,
} from '../../../src/agent-execution/infrastructure/agents/sessions/session-errors.js';
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { sessionEvent } from '../../_helpers/session-events.js';

const INTAKE = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const KEY = featureSessionKey('cr-intake', INTAKE);

const TIMINGS: SessionLeaseTimings = {
  ttlMs: 1500,
  renewMs: 150,
  grantMs: 600,
  ladderMs: 300,
  acquireWaitMs: 2000,
  hostedOpenWaitMs: 300,
  acquirePollMs: 50,
  takeoverSettleMs: 50,
};

function input(overrides: Partial<OpenHostedSessionInput> = {}): OpenHostedSessionInput {
  return {
    key: KEY,
    owner: featureOwner('cr-intake', INTAKE, CUSTOMER),
    harness: 'claude_code',
    maxBudgetUsd: 10,
    agentId: 'agent-1',
    params: {
      cwd: '/worktrees/cr-intake/i1',
      initialPrompt: 'Read the work item.',
      model: 'claude-sonnet',
      authMode: 'subscription',
      permissionMode: 'default',
    },
    ...overrides,
  };
}

describe('hosted sessions on the session lease', () => {
  let runner: FakeAgentSessionRunner;
  let leases: InMemorySessionLeaseStore;
  let anchors: InMemoryHostedSessionStore;
  const hosts: HostedSessions[] = [];

  // One api process: its own boot, the shared database.
  function api(bootId: string, hostname = 'box'): HostedSessions {
    const host = new HostedSessions(getLogger(), 10, 0, anchors, {
      leases: () => leases,
      identity: { hostname, bootId },
      timings: TIMINGS,
    });
    hosts.push(host);
    return host;
  }

  beforeEach(() => {
    runner = new FakeAgentSessionRunner([sessionEvent.started('prov-1')]);
    registerAgentSessionRunner(runner);
    leases = new InMemorySessionLeaseStore();
    anchors = new InMemoryHostedSessionStore(() => leases);
  });

  afterEach(async () => {
    for (const host of hosts) await host.shutdown();
    hosts.length = 0;
    resetAgentSessionRunner();
    resetAuditEmitter();
  });

  // The record (step 11): the api's shutdown under a session, and the open that resumes it.
  it('says so on the record: session.interrupted (shutdown), then session.resumed on the reopen', async () => {
    const audit = new FakeAuditEmitter();
    registerAuditEmitter(audit);
    const before = api('boot-a');
    await before.open(input());
    await before.shutdown();
    const after = api('boot-b');
    await after.open(input());

    const subject = { ownerFeature: 'cr-intake', ownerId: INTAKE };
    expect(audit.events.filter((e) => e.type.startsWith('session.'))).toEqual([
      {
        type: 'session.interrupted',
        subject,
        payload: { key: KEY, cause: 'shutdown', providerSessionId: 'prov-1' },
      },
      {
        type: 'session.resumed',
        subject,
        payload: {
          key: KEY,
          providerSessionId: 'prov-1',
          previousActivityRecordId: null,
          harness: 'claude_code',
          model: 'claude-sonnet',
          fork: false,
          endReason: 'interrupted',
        },
      },
    ]);
  });

  it('holds the key’s lease while open, with the anchor written before the session is handed back', async () => {
    const host = api('boot-a');
    await host.open(input());

    const lease = leases.rows.get(KEY);
    expect(lease).toMatchObject({ epoch: 1, releasedAt: null });
    expect(lease?.holder).toMatch(/^api:box:boot-a:/u);
    expect(anchors.rows.get(KEY)).toMatchObject({
      status: 'live',
      providerSessionId: 'prov-1',
      driver: 'api',
      endReason: null,
      leaseEpoch: 1,
      tuple: {
        agentId: 'agent-1',
        harness: 'claude_code',
        model: 'claude-sonnet',
        cwd: '/worktrees/cr-intake/i1',
        lookOnly: false,
      },
    });
    expect(runner.opened[0]?.leash?.epoch).toBe(1);
  });

  it('another process’s open waits, then SessionBusyError; this process’s re-open fails at once', async () => {
    const one = api('boot-a');
    await one.open(input());

    const other = api('boot-b', 'other-box');
    const started = Date.now();
    await expect(other.open(input())).rejects.toBeInstanceOf(SessionBusyError);
    expect(Date.now() - started).toBeGreaterThanOrEqual(TIMINGS.hostedOpenWaitMs - 20);

    const acquires = leases.calls.filter((c) => c.op === 'acquire').length;
    const again = Date.now();
    const refused = one.open(input());
    await expect(refused).rejects.toBeInstanceOf(SessionAlreadyOpenError);
    await expect(refused).rejects.not.toBeInstanceOf(SessionBusyError);
    expect(Date.now() - again).toBeLessThan(TIMINGS.hostedOpenWaitMs);
    expect(leases.calls.filter((c) => c.op === 'acquire')).toHaveLength(acquires);
  });

  it('a background open waits the full bound, and gets the key once its holder lets go', async () => {
    const one = api('boot-a');
    await one.open(input());
    const other = api('boot-b', 'other-box');
    setTimeout(() => {
      void one.close(KEY);
    }, TIMINGS.hostedOpenWaitMs + 100);
    await other.open(input({ background: true }));
    expect(leases.rows.get(KEY)?.epoch).toBe(2);
    expect(leases.rows.get(KEY)?.holder).toMatch(/^api:other-box:boot-b:/u);
    // It resumed the session the first process left.
    expect(runner.opened[1]?.resume).toBe('prov-1');
  });

  it('a stored tuple that does not match starts fresh; a row from before the tuple resumes', async () => {
    const host = api('boot-a');
    await host.open(input());
    await host.close(KEY);

    await host.open(input({ params: { ...input().params, model: 'claude-opus' } }));
    expect(runner.opened[1]?.resume).toBeUndefined();
    expect(anchors.rows.get(KEY)?.tuple.model).toBe('claude-opus');
    await host.close(KEY);

    // A row from before 01: no tuple at all.
    const legacy = anchors.rows.get(KEY);
    if (legacy === undefined) throw new Error('no row');
    legacy.tuple = { agentId: null, harness: null, model: null, cwd: null, lookOnly: false };
    legacy.providerSessionId = 'prov-old';
    await host.open(input());
    expect(runner.opened[2]?.resume).toBe('prov-old');
    expect(anchors.rows.get(KEY)?.tuple.model).toBe('claude-sonnet');
  });

  it('a database error refuses the open, and the lease goes with it', async () => {
    const host = api('boot-a');
    const read = anchors.get.bind(anchors);
    anchors.get = () => Promise.reject(new Error('database down'));
    await expect(host.open(input())).rejects.toThrow('database down');
    expect(host.isOpen(KEY)).toBe(false);
    expect(runner.opened).toHaveLength(0);
    expect(leases.rows.get(KEY)?.releasedAt).not.toBeNull();
    anchors.get = read;
    await host.open(input());
    expect(host.isOpen(KEY)).toBe(true);
  });

  it('the api’s shutdown parks every session and releases its lease; the next boot tells the feature once', async () => {
    const before = api('boot-a');
    await before.open(input());
    await before.shutdown();
    expect(before.isOpen(KEY)).toBe(false);
    expect(anchors.rows.get(KEY)).toMatchObject({ status: 'parked', endReason: 'interrupted' });
    expect(leases.rows.get(KEY)?.releasedAt).not.toBeNull();

    const after = api('boot-b');
    const told: [string, string][] = [];
    after.onParked('cr-intake', (key, why) => {
      told.push([key, why]);
      return Promise.resolve();
    });
    const recovered = await after.recover();
    expect(recovered.map((row) => row.key)).toEqual([KEY]);
    expect(told).toEqual([[KEY, 'restart']]);
    // Told once: a later boot finds nothing to tell.
    expect(await api('boot-c').recover()).toEqual([]);
    // And the next open resumes the session.
    await after.open(input());
    expect(runner.opened[1]?.resume).toBe('prov-1');
  });

  it('Cancel’s forget clears the anchor under its own acquire, and the next open starts over', async () => {
    const host = api('boot-a');
    await host.open(input());
    await host.close(KEY);
    const acquires = leases.calls.filter((c) => c.op === 'acquire').length;

    await host.forget(KEY);
    expect(leases.calls.filter((c) => c.op === 'acquire')).toHaveLength(acquires + 1);
    expect(anchors.rows.get(KEY)).toMatchObject({
      providerSessionId: null,
      endReason: 'cancelled',
      leaseEpoch: 2,
    });
    expect(leases.rows.get(KEY)).toMatchObject({ epoch: 2 });
    expect(leases.rows.get(KEY)?.releasedAt).not.toBeNull();

    await host.open(input());
    expect(runner.opened[1]?.resume).toBeUndefined();
  });

  it('a forget on a key another process drives is refused', async () => {
    await api('boot-a').open(input());
    await expect(api('boot-b', 'other-box').forget(KEY)).rejects.toBeInstanceOf(SessionBusyError);
    expect(anchors.rows.get(KEY)?.providerSessionId).toBe('prov-1');
  });

  it('recover leaves a row another live process holds, and parks this api’s abandoned one', async () => {
    const otherKey = featureSessionKey('cr-intake', 'other-intake');
    // Another api, alive, holds its session.
    const other = api('boot-x', 'other-box');
    await other.open(input({ key: otherKey }));
    // This api's previous boot died holding KEY: its lease ran out, its row says live.
    await anchors.writeAnchor(
      KEY,
      (await leases.acquire(KEY, 'api:box:boot-old:r1', 1))?.epoch ?? 0,
      {
        status: 'live',
        driver: 'api',
        providerSessionId: 'prov-dead',
        owner: featureOwner('cr-intake', INTAKE, CUSTOMER),
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 5));

    const rows = await api('boot-new').recover();
    expect(rows.map((row) => row.key)).toEqual([KEY]);
    expect(anchors.rows.get(KEY)?.status).toBe('parked');
    expect(anchors.rows.get(otherKey)?.status).toBe('live');
    expect(other.isOpen(otherKey)).toBe(true);
  });

  it('a lost lease ends the session; nothing more is written for it', async () => {
    const host = api('boot-a');
    await host.open(input());
    const session = runner.lastSession;
    leases.failNext('renew', 'zero_rows');
    await new Promise((resolve) => setTimeout(resolve, TIMINGS.renewMs * 3));
    expect(host.isOpen(KEY)).toBe(false);
    expect(await session?.onClosed()).toEqual({ cause: 'cancelled' });
    // The row keeps what the session last wrote: the next open resumes it.
    expect(anchors.rows.get(KEY)).toMatchObject({ status: 'live', providerSessionId: 'prov-1' });
    expect(leases.calls.some((c) => c.op === 'release')).toBe(false);
  });
});
