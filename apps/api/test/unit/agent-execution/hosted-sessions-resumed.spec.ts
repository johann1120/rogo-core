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
const KEY = featureSessionKey('assist', CONV);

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

function input(model = 'claude-sonnet'): OpenHostedSessionInput {
  return {
    key: KEY,
    owner: featureOwner('assist', CONV, CUSTOMER),
    harness: 'claude_code',
    maxBudgetUsd: null,
    agentId: 'agent-1',
    resumePrompt: 'The message',
    params: {
      cwd: '/fake/assist',
      initialPrompt: 'Earlier conversation, then the message',
      model,
      authMode: 'subscription',
      permissionMode: 'default',
    },
  };
}

describe('HostedSessions.open reports whether it resumed', () => {
  let runner: FakeAgentSessionRunner;
  let host: HostedSessions;

  beforeEach(() => {
    runner = new FakeAgentSessionRunner([sessionEvent.started('session-1')]);
    registerAgentSessionRunner(runner);
    const leases = new InMemorySessionLeaseStore();
    host = new HostedSessions(getLogger(), 10, 0, new InMemoryHostedSessionStore(() => leases), {
      leases: () => leases,
      identity: { hostname: 'box', bootId: 'boot-a' },
      timings: TIMINGS,
    });
    registerAuditEmitter(new FakeAuditEmitter());
  });

  afterEach(async () => {
    await host.shutdown();
    resetAgentSessionRunner();
    resetAuditEmitter();
  });

  it('starts fresh the first time, with the initial prompt', async () => {
    expect((await host.open(input())).resumed).toBe(false);
    expect(runner.opened[0]?.initialPrompt).toBe('Earlier conversation, then the message');
  });

  it('resumes its own transcript on the same tuple, with the resume prompt', async () => {
    await host.open(input());
    await host.close(KEY);
    expect((await host.open(input())).resumed).toBe(true);
    expect(runner.opened[1]).toMatchObject({ resume: 'session-1', initialPrompt: 'The message' });
  });

  it('starts fresh when the tuple changed, with the initial prompt', async () => {
    await host.open(input());
    await host.close(KEY);
    expect((await host.open(input('claude-opus'))).resumed).toBe(false);
    expect(runner.opened[1]?.resume).toBeUndefined();
    expect(runner.opened[1]?.initialPrompt).toBe('Earlier conversation, then the message');
  });
});
