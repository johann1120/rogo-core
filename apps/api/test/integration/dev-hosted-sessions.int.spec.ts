// The dev park route (_plans/mvp-rework/02-base-conversation.md, B2): a hosted session parked on
// demand, as an idle reclaim parks it — the process torn down, the row `parked`, the feature that
// owns it told why — so a spec can prove what happens after a park without waiting 15 minutes. It
// answers 404 for a key with no live session, and it does not exist in production.

import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { registerAgentSessionService } from '../../src/agent-execution/core/ports/AgentSessionService.port.js';
import type { SessionParkReason } from '../../src/agent-execution/core/ports/SessionHost.port.js';
import {
  AgentSessionBridge,
  type AgentSessionTransport,
} from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { AgentSessionService } from '../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HostedSessions } from '../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { createInteractiveHost } from '../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { env } from '../../src/env.js';
import { buildApiRouter } from '../../src/features/index.js';
import { getLogger } from '../../src/logger.js';
import { FakeAgentSessionLog } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionRunner } from '../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { createInMemoryStore } from '../../src/shared/core/ports/__fakes__/store.js';

import { onLoopback } from '../_helpers/loopback.js';
import { sessionEvent } from '../_helpers/session-events.js';

import { buildTestApp, resetAllPorts, type TestHarness } from './_setup.js';

const auth = { 'x-test-user': 'tester' };
const FEATURE = 'cr-intake';
const KEY = `${FEATURE}:intake-1`;

let harness: TestHarness;

function ignore(): void {
  // a transport that keeps nothing
}
let runner: FakeAgentSessionRunner;
let rows: InMemoryHostedSessionStore;
let hosted: HostedSessions;
let told: { key: string; why: SessionParkReason }[];

// A feature's session, opened as a feature opens one.
async function openFeatureSession(key = KEY): Promise<void> {
  runner.setScript([sessionEvent.started('provider-1')]);
  await hosted.open({
    key,
    owner: {
      kind: 'feature',
      feature: FEATURE,
      id: key.slice(FEATURE.length + 1),
      customerId: 'c-1',
    },
    harness: 'claude_code',
    params: {
      cwd: '/tmp',
      initialPrompt: 'Read the work item.',
      model: 'fake',
      permissionMode: 'default',
      authMode: 'none',
    },
    maxBudgetUsd: null,
    agentId: null,
  });
}

beforeEach(() => {
  harness = buildTestApp();
  runner = new FakeAgentSessionRunner();
  registerAgentSessionRunner(runner);
  rows = new InMemoryHostedSessionStore();
  hosted = new HostedSessions(getLogger(), 10, 0, rows);
  registerAgentSessionService(
    new AgentSessionService(getLogger(), 10, 0, createInteractiveHost(), hosted),
  );
  told = [];
  hosted.onParked(FEATURE, (key, why) => {
    told.push({ key, why });
    return Promise.resolve();
  });
});

afterEach(() => {
  resetAllPorts();
  resetAgentSessionRunner();
});

describe('POST /api/dev/hosted-sessions/park', () => {
  it('parks a live key: 204, the session closed, its row parked, its feature told idle', async () => {
    await openFeatureSession();
    expect(hosted.has(KEY)).toBe(true);
    expect((await rows.get(KEY))?.status).toBe('live');

    const res = await request(harness.app)
      .post('/api/dev/hosted-sessions/park')
      .set(auth)
      .send({ key: KEY });

    expect(res.status).toBe(204);
    expect(hosted.has(KEY)).toBe(false);
    expect(hosted.isParked(KEY)).toBe(true);
    expect(runner.lastSession?.closed).toBe(true);
    // The resume anchor is kept: the next open resumes the transcript.
    expect(await rows.get(KEY)).toMatchObject({ status: 'parked' });
    expect(told).toEqual([{ key: KEY, why: 'idle' }]);
  });

  it('writes `paused` to the transcript, as every park but a failed relay does (02 S1)', async () => {
    // The relay production attaches to the host: the bridge, over a transport that keeps nothing.
    const log = new FakeAgentSessionLog(createInMemoryStore());
    const transport: AgentSessionTransport = {
      emit: ignore,
      setInboundHandler: ignore,
      endRoom: ignore,
      setBacklogProvider: ignore,
    };
    hosted.attachRelay(new AgentSessionBridge(hosted, transport, getLogger, log));
    await openFeatureSession();

    const res = await request(harness.app)
      .post('/api/dev/hosted-sessions/park')
      .set(auth)
      .send({ key: KEY });

    expect(res.status).toBe(204);
    const statuses = (await log.readLatest(KEY, 50)).flatMap((event) =>
      event.kind === 'session.status' ? [{ status: event.status, reason: event.reason }] : [],
    );
    expect(statuses.at(-1)).toEqual({ status: 'paused', reason: 'session closed: idle timeout' });
  });

  it('parks for the reason given', async () => {
    await openFeatureSession();
    const res = await request(harness.app)
      .post('/api/dev/hosted-sessions/park')
      .set(auth)
      .send({ key: KEY, reason: 'relay_failed' });
    expect(res.status).toBe(204);
    expect(hosted.parkedFor(KEY)?.reason).toBe('relay_failed');
    expect(told).toEqual([{ key: KEY, why: 'relay_failed' }]);
  });

  it('answers 404 for a key with no live session, and parks nothing', async () => {
    await openFeatureSession();
    const res = await request(harness.app)
      .post('/api/dev/hosted-sessions/park')
      .set(auth)
      .send({ key: `${FEATURE}:other` });
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(hosted.has(KEY)).toBe(true);
    expect(told).toEqual([]);
  });

  it('refuses a reason it does not know', async () => {
    await openFeatureSession();
    const res = await request(harness.app)
      .post('/api/dev/hosted-sessions/park')
      .set(auth)
      .send({ key: KEY, reason: 'restart' });
    expect(res.status).toBe(400);
    expect(hosted.has(KEY)).toBe(true);
  });

  it('does not exist in production', async () => {
    await openFeatureSession();
    const before = env.NODE_ENV;
    let router: express.Router;
    try {
      (env as { NODE_ENV: typeof env.NODE_ENV }).NODE_ENV = 'production';
      router = buildApiRouter();
    } finally {
      (env as { NODE_ENV: typeof env.NODE_ENV }).NODE_ENV = before;
    }
    const app = onLoopback(express().use(express.json()).use('/api', router));
    const res = await request(app).post('/api/dev/hosted-sessions/park').send({ key: KEY });
    expect(res.status).toBe(404);
    // Nothing answered it: the session is still live.
    expect(hosted.has(KEY)).toBe(true);
    expect(told).toEqual([]);
  });
});
