// `HostedSessions.open`'s fork (_plans/mvp-rework/04-join-any-session.md, step 9, "Ask a copy"):
// a key with no anchor of its own opens as a fork of another key's anchored session — the runner is
// handed the source's provider id with `forkSession`, the new key gets its own anchor and lease,
// the source's lease and anchor are never touched — and once it has an anchor, a re-open resumes
// its own session (no second fork). A source with no session, or another tuple, is refused.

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
import { featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerAuditEmitter,
  resetAuditEmitter,
} from '../../../src/platform/core/ports/AuditEmitter.port.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { sessionEvent } from '../../_helpers/session-events.js';

const CONV = '44444444-4444-4444-8444-444444444444';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const RUN_KEY = featureSessionKey('step', '55555555-5555-4555-8555-555555555555');
const COPY_KEY = featureSessionKey('run-copy', CONV);
const CWD = '/worktrees/cr-9';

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

function copyInput(overrides: Partial<OpenHostedSessionInput> = {}): OpenHostedSessionInput {
  return {
    key: COPY_KEY,
    owner: featureOwner('run-copy', CONV, CUSTOMER),
    harness: 'claude_code',
    maxBudgetUsd: null,
    agentId: 'agent-1',
    fork: { from: RUN_KEY },
    params: {
      cwd: CWD,
      initialPrompt: 'Where are you in the task?',
      model: 'claude-sonnet',
      authMode: 'subscription',
      permissionMode: 'default',
    },
    ...overrides,
  };
}

describe('HostedSessions.open with { fork: { from } }', () => {
  let runner: FakeAgentSessionRunner;
  let leases: InMemorySessionLeaseStore;
  let anchors: InMemoryHostedSessionStore;
  let host: HostedSessions;
  let audit: FakeAuditEmitter;

  // The run's own anchor, as the worker's driver leaves it while the run runs.
  async function anchorTheRun(tuple: { model?: string; cwd?: string } = {}): Promise<void> {
    const lease = await leases.acquire(RUN_KEY, 'worker:box:boot:1', 60_000);
    if (lease === null) throw new Error('no lease');
    await anchors.writeAnchor(RUN_KEY, lease.epoch, {
      status: 'live',
      providerSessionId: 'run-session-1',
      driver: 'worker',
      endReason: null,
      maxBudgetUsd: null,
      tuple: {
        agentId: 'agent-1',
        harness: 'claude_code',
        model: tuple.model ?? 'claude-sonnet',
        cwd: tuple.cwd ?? CWD,
        lookOnly: false,
      },
    });
  }

  beforeEach(() => {
    runner = new FakeAgentSessionRunner([sessionEvent.started('copy-session-1')]);
    registerAgentSessionRunner(runner);
    leases = new InMemorySessionLeaseStore();
    anchors = new InMemoryHostedSessionStore(() => leases);
    host = new HostedSessions(getLogger(), 10, 0, anchors, {
      leases: () => leases,
      identity: { hostname: 'box', bootId: 'boot-a' },
      timings: TIMINGS,
    });
    audit = new FakeAuditEmitter();
    registerAuditEmitter(audit);
  });

  afterEach(async () => {
    await host.shutdown();
    resetAgentSessionRunner();
    resetAuditEmitter();
  });

  it('forks the run’s anchored session under the new key, leaving the run’s lease and anchor alone', async () => {
    await anchorTheRun();
    const runLease = { ...leases.rows.get(RUN_KEY) };

    await host.open(copyInput());

    expect(runner.opened[0]).toMatchObject({ resume: 'run-session-1', forkSession: true });
    expect(anchors.rows.get(COPY_KEY)).toMatchObject({
      status: 'live',
      providerSessionId: 'copy-session-1',
      driver: 'api',
      tuple: { agentId: 'agent-1', harness: 'claude_code', model: 'claude-sonnet', cwd: CWD },
    });
    expect(leases.rows.get(COPY_KEY)).toMatchObject({ epoch: 1, releasedAt: null });
    // The run's own lease and anchor: as the worker left them.
    expect(leases.rows.get(RUN_KEY)).toEqual(runLease);
    expect(anchors.rows.get(RUN_KEY)).toMatchObject({
      providerSessionId: 'run-session-1',
      driver: 'worker',
    });
    const resumed = audit.events.find((e) => e.type === 'session.resumed');
    expect(resumed?.payload).toMatchObject({
      key: COPY_KEY,
      providerSessionId: 'run-session-1',
      fork: true,
    });
  });

  it('a re-open of the copy (after a park) resumes its own session, not a second fork', async () => {
    await anchorTheRun();
    await host.open(copyInput());
    await host.close(COPY_KEY);

    await host.open(copyInput());

    expect(runner.opened[1]?.resume).toBe('copy-session-1');
    expect(runner.opened[1]?.forkSession).toBeUndefined();
  });

  it('is refused when the source names no session, and nothing is opened', async () => {
    await expect(host.open(copyInput())).rejects.toThrow(/nothing to fork/u);
    expect(runner.opened).toHaveLength(0);
    expect(host.isOpen(COPY_KEY)).toBe(false);
    // The copy's lease went with the refusal.
    expect(leases.rows.get(COPY_KEY)?.releasedAt).not.toBeNull();
  });

  it('is refused when the source ran on another tuple (another cwd: the transcript is not found there)', async () => {
    await anchorTheRun({ cwd: '/worktrees/elsewhere' });
    await expect(host.open(copyInput())).rejects.toThrow(/tuple_mismatch/u);
    expect(runner.opened).toHaveLength(0);
  });
});
