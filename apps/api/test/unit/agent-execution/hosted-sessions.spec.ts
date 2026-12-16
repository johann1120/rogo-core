// The session host's contract (_plans/initiatives-and-epics/detailed-design-stage2.md,
// chunk 4b), against the fake runner and the in-memory row store: open, park
// when idle, open again on a parked key with what it missed, send and answer
// on a parked key, the budget cap across a resume, emit, close and forget;
// two owners at once; a restart parks every live row and tells each feature.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { featureSessionKey } from '../../../src/agent-execution/core/domain/session-key.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
  type SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  registerAgentTraceRepository,
  resetAgentTraceRepository,
} from '../../../src/agent-execution/core/ports/AgentTraceRepository.port.js';
import type { OpenHostedSessionInput } from '../../../src/agent-execution/core/ports/SessionHost.port.js';
import {
  registerSessionTracker,
  resetSessionTracker,
} from '../../../src/agent-execution/core/ports/SessionTracker.port.js';
import {
  HostedSessions,
  type SessionRelay,
} from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  SessionAlreadyOpenError,
  SessionCapReachedError,
} from '../../../src/agent-execution/infrastructure/agents/sessions/session-errors.js';
import { activityOwner, featureOwner } from '../../../src/change-requests/core/domain/run-owner.js';
import { getLogger } from '../../../src/logger.js';
import {
  registerModelRequestPricer,
  resetModelRequestPricer,
} from '../../../src/models/core/ports/ModelRequestPricer.port.js';
import {
  registerProviderRegistry,
  resetProviderRegistry,
} from '../../../src/models/core/ports/ProviderRegistry.port.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeAgentTraceRepository } from '../../../src/shared/core/ports/__fakes__/FakeAgentTraceRepository.js';
import { FakeProviderRegistry } from '../../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { FakeSessionTracker } from '../../../src/shared/core/ports/__fakes__/FakeSessionTracker.js';
import {
  createInMemoryStore,
  type InMemoryStore,
} from '../../../src/shared/core/ports/__fakes__/store.js';
import { sessionEvent } from '../../_helpers/session-events.js';
import { withInMemorySessionLeases } from '../../_helpers/session-leases.js';

withInMemorySessionLeases();

const TICKET = '11111111-1111-4111-8111-111111111111';
const INTAKE = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';
const FEATURE_KEY = featureSessionKey('cr-intake', INTAKE);
const IDLE = 1000;

function crInput(overrides: Partial<OpenHostedSessionInput> = {}): OpenHostedSessionInput {
  return {
    key: TICKET,
    owner: activityOwner('record-1', 'cr-1'),
    harness: 'claude_code',
    maxBudgetUsd: 10,
    agentId: 'agent-1',
    params: {
      cwd: '/worktrees/cr-1',
      initialPrompt: 'Work on it.',
      model: 'claude-sonnet',
      authMode: 'subscription',
      permissionMode: 'default',
    },
    ...overrides,
  };
}

function featureInput(overrides: Partial<OpenHostedSessionInput> = {}): OpenHostedSessionInput {
  return crInput({
    key: FEATURE_KEY,
    owner: featureOwner('cr-intake', INTAKE, CUSTOMER),
    params: {
      cwd: '/worktrees/cr-intake/i1',
      initialPrompt: 'Read the work item.',
      model: 'claude-sonnet',
      authMode: 'subscription',
      permissionMode: 'default',
      correlationId: 'corr-intake',
    },
    ...overrides,
  });
}

// Drains the session's stream far enough that its `started` status has been
// read and the init watcher has run.
async function readUntilStarted(host: HostedSessions, key: string): Promise<void> {
  const iterator = host.events(key)[Symbol.asyncIterator]();
  await iterator.next(); // started
  await iterator.next(); // thinking
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function recordingRelay(): SessionRelay & {
  attached: { key: string; correlationId: string }[];
  events: { key: string; body: SessionEventBody }[];
} {
  const attached: { key: string; correlationId: string }[] = [];
  const events: { key: string; body: SessionEventBody }[] = [];
  return {
    attached,
    events,
    attach: (key, correlationId) => {
      attached.push({ key, correlationId });
    },
    recordOwnerEvent: (key, body) => {
      events.push({ key, body });
      return Promise.resolve();
    },
  };
}

function byKey(a: string, b: string): number {
  return a.localeCompare(b);
}

// The relay's part: read everything a session emits, to its end.
async function drain(host: HostedSessions, key: string): Promise<void> {
  const iterator = host.events(key)[Symbol.asyncIterator]();
  while (!(await iterator.next()).done) {
    // each event is the recorder's to see on its way through
  }
}

describe('HostedSessions', () => {
  let runner: FakeAgentSessionRunner;
  let store: InMemoryHostedSessionStore;
  let host: HostedSessions;

  beforeEach(() => {
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    store = new InMemoryHostedSessionStore();
    host = new HostedSessions(getLogger(), 10, 0, store);
  });

  afterEach(() => {
    resetAgentSessionRunner();
    vi.useRealTimers();
  });

  // The ticket's row as a session that ended on `prov-1` leaves it.
  async function endedRow(result: {
    costUsd: number | null;
    resultSubtype: string | null;
  }): Promise<void> {
    await store.markLive(TICKET, { owner: null, maxBudgetUsd: 10 });
    await store.setProviderSessionId(TICKET, 'prov-1');
    await store.recordResult(TICKET, result);
    await store.setStatus(TICKET, 'ended');
  }

  it('opens a session with the owner params, marks its row live, and records the anchor on init', async () => {
    runner.setScript([sessionEvent.started('prov-1')]);
    const { sessionId } = await host.open(featureInput());

    expect(sessionId).toBe('fake_ias_1');
    expect(host.isOpen(FEATURE_KEY)).toBe(true);
    expect(runner.opened[0]).toMatchObject({ cwd: '/worktrees/cr-intake/i1', maxBudgetUsd: 10 });
    expect(runner.opened[0]?.resume).toBeUndefined();
    expect(store.rows.get(FEATURE_KEY)).toMatchObject({
      status: 'live',
      ownerFeature: 'cr-intake',
      ownerId: INTAKE,
      maxBudgetUsd: 10,
    });

    await readUntilStarted(host, FEATURE_KEY);
    expect(store.rows.get(FEATURE_KEY)?.providerSessionId).toBe('prov-1');
  });

  it('holds two owners at once under one cap, one session per key', async () => {
    const capped = new HostedSessions(getLogger(), 2, 0, store);
    await capped.open(crInput());
    await capped.open(featureInput());

    expect(capped.enumerate().map(({ key }) => key)).toEqual([TICKET, FEATURE_KEY]);
    // A CR ticket's row names no feature: the ticket is its owner.
    expect(store.rows.get(TICKET)?.ownerFeature).toBeNull();
    await expect(capped.open(featureInput())).rejects.toBeInstanceOf(SessionAlreadyOpenError);
    await expect(capped.open(crInput({ key: 'another-ticket' }))).rejects.toBeInstanceOf(
      SessionCapReachedError,
    );
  });

  it("attaches a feature's session to the relay on open, and leaves a CR ticket's to its route", async () => {
    const relay = recordingRelay();
    host.attachRelay(relay);
    await host.open(crInput());
    await host.open(featureInput());

    expect(relay.attached).toEqual([{ key: FEATURE_KEY, correlationId: 'corr-intake' }]);
  });

  it("emits an owner's own event through the relay", async () => {
    const relay = recordingRelay();
    host.attachRelay(relay);
    await host.open(featureInput());
    const drafted: SessionEventBody = {
      kind: 'system.note',
      actor: 'system',
      level: 'info',
      text: 'Draft 2',
    };

    await host.emit(FEATURE_KEY, drafted);

    expect(relay.events).toEqual([{ key: FEATURE_KEY, body: drafted }]);
  });

  it('parks an idle session, tells its feature, answers `parked` to send and answer, and resumes on the next open with what it missed', async () => {
    vi.useFakeTimers();
    const idle = new HostedSessions(getLogger(), 10, IDLE, store);
    const told: { key: string; why: string }[] = [];
    idle.onParked('cr-intake', (key, why) => {
      told.push({ key, why });
      return Promise.resolve();
    });
    runner.setScript([sessionEvent.started('prov-1')]);
    await idle.open(featureInput());
    await readUntilStarted(idle, FEATURE_KEY);
    const first = runner.lastSession;

    await vi.advanceTimersByTimeAsync(IDLE);

    expect(first?.closed).toBe(true);
    expect(idle.isOpen(FEATURE_KEY)).toBe(false);
    expect(idle.isParked(FEATURE_KEY)).toBe(true);
    expect(told).toEqual([{ key: FEATURE_KEY, why: 'idle' }]);
    expect(store.rows.get(FEATURE_KEY)).toMatchObject({
      status: 'parked',
      providerSessionId: 'prov-1',
    });
    expect(await idle.send(FEATURE_KEY, 'Use Postgres.')).toBe('parked');
    expect(await idle.answer(FEATURE_KEY, 'call-1', [{ questionId: 'Q1', optionId: 'a' }])).toBe(
      'parked',
    );

    await idle.open(
      featureInput({
        params: { ...featureInput().params, initialPrompt: 'The owner answered Q1: Postgres.' },
      }),
    );

    expect(runner.opened[1]).toMatchObject({
      resume: 'prov-1',
      initialPrompt: 'The owner answered Q1: Postgres.',
    });
    expect(idle.isParked(FEATURE_KEY)).toBe(false);
    expect(store.rows.get(FEATURE_KEY)?.status).toBe('live');
  });

  it('sends and answers into a live session', async () => {
    await host.open(featureInput());

    expect(await host.send(FEATURE_KEY, 'Queued.', { queue: true })).toBe('sent');
    expect(await host.answer(FEATURE_KEY, 'call-1', [{ questionId: 'Q1', text: 'Yes' }])).toBe(
      'delivered',
    );
    expect(runner.lastSession?.sentUserMessages).toEqual(['Queued.']);
  });

  // 02-base-conversation A3: the steer-vs-queue choice reaches the runner as sent.
  it('send forwards the priority; queue: true still means next, an explicit priority wins', async () => {
    await host.open(featureInput());
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no session');
    const sent = vi.spyOn(session, 'sendUserMessage');

    await host.send(FEATURE_KEY, 'steer', { priority: 'now' });
    await host.send(FEATURE_KEY, 'after', { priority: 'next' });
    await host.send(FEATURE_KEY, 'default');
    await host.send(FEATURE_KEY, 'queued', { queue: true });
    await host.send(FEATURE_KEY, 'explicit', { priority: 'now', queue: true });

    expect(sent.mock.calls).toEqual([
      ['steer', 'now'],
      ['after', 'next'],
      ['default', undefined],
      ['queued', 'next'],
      ['explicit', 'now'],
    ]);
  });

  it('emit throws when no relay is attached, and carries opensTurn to the relay', async () => {
    await host.open(featureInput());
    const note: SessionEventBody = {
      kind: 'system.note',
      actor: 'system',
      level: 'info',
      text: 'x',
    };
    await expect(host.emit(FEATURE_KEY, note)).rejects.toThrow('no relay is attached');

    const relay = recordingRelay();
    const opens: (boolean | undefined)[] = [];
    host.attachRelay({
      ...relay,
      recordOwnerEvent: (key, body, opts) => {
        opens.push(opts?.opensTurn);
        return relay.recordOwnerEvent(key, body, opts);
      },
    });
    await host.emit(FEATURE_KEY, note, { opensTurn: true });
    await host.emit(FEATURE_KEY, note);
    expect(opens).toEqual([true, undefined]);
    expect(relay.events).toHaveLength(2);
  });

  it('opens with the resume prompt only when it resumes', async () => {
    runner.setScript([sessionEvent.started('prov-1')]);
    await host.open(featureInput({ resumePrompt: 'Only this.' }));
    await readUntilStarted(host, FEATURE_KEY);
    // Fresh: the initial prompt, whatever the resume prompt says.
    expect(runner.opened[0]?.initialPrompt).toBe('Read the work item.');
    await host.park(FEATURE_KEY, 'idle');

    await host.open(featureInput({ resumePrompt: 'Only this.' }));
    expect(runner.opened[1]).toMatchObject({ resume: 'prov-1', initialPrompt: 'Only this.' });
  });

  it('raises the budget cap on a resume after the session spent it, by what the provider reported', async () => {
    runner.setScript([sessionEvent.started('prov-1'), sessionEvent.ended()]);
    runner.setTerminalResult({
      finalText: '',
      sessionId: 'prov-1',
      totalCostUsd: 1.25,
      resultSubtype: 'error_max_budget_usd',
    });
    const terminals: string[] = [];
    await host.open(crInput(), {
      onTerminal: (result) => {
        terminals.push(result.resultSubtype ?? '');
        return Promise.resolve();
      },
    });
    const iterator = host.events(TICKET)[Symbol.asyncIterator]();
    for (let i = 0; i < 6; i += 1) {
      if ((await iterator.next()).done) break;
    }
    await runner.lastSession?.onClosed();
    for (let i = 0; i < 10; i += 1) await Promise.resolve();

    expect(terminals).toEqual(['error_max_budget_usd']);
    expect(host.isOpen(TICKET)).toBe(false);
    expect(store.rows.get(TICKET)).toMatchObject({
      status: 'ended',
      costUsd: 1.25,
      lastResultSubtype: 'error_max_budget_usd',
    });

    runner.setScript([]);
    await host.open(crInput());
    expect(runner.opened[1]).toMatchObject({ resume: 'prov-1', maxBudgetUsd: 11.25 });
  });

  it('leaves the cap alone when the spent run reported no cost', async () => {
    await endedRow({ costUsd: null, resultSubtype: 'error_max_budget_usd' });

    await host.open(crInput());

    expect(runner.opened[0]).toMatchObject({ resume: 'prov-1', maxBudgetUsd: 10 });
  });

  it('does not raise the cap after a run that ended any other way', async () => {
    await endedRow({ costUsd: 3, resultSubtype: 'success' });

    await host.open(crInput());

    expect(runner.opened[0]).toMatchObject({ resume: 'prov-1', maxBudgetUsd: 10 });
  });

  it('close ends the session and keeps the anchor; forget starts the next one over', async () => {
    runner.setScript([sessionEvent.started('prov-1')]);
    await host.open(featureInput());
    await readUntilStarted(host, FEATURE_KEY);

    await host.close(FEATURE_KEY);
    expect(runner.lastSession?.closed).toBe(true);
    expect(store.rows.get(FEATURE_KEY)).toMatchObject({
      status: 'ended',
      providerSessionId: 'prov-1',
    });

    await host.forget(FEATURE_KEY);
    runner.setScript([]);
    await host.open(featureInput());
    expect(runner.opened[1]?.resume).toBeUndefined();
  });

  it("after a restart parks every live row and tells each row's feature, never a CR ticket's", async () => {
    await store.markLive(TICKET, { owner: null, maxBudgetUsd: 10 });
    await store.markLive(FEATURE_KEY, {
      owner: featureOwner('cr-intake', INTAKE, CUSTOMER),
      maxBudgetUsd: 10,
    });
    await store.markLive(featureSessionKey('other-feature', INTAKE), {
      owner: featureOwner('other-feature', INTAKE, CUSTOMER),
      maxBudgetUsd: null,
    });
    await store.setStatus(featureSessionKey('other-feature', INTAKE), 'ended');
    const told: { key: string; why: string }[] = [];
    // One timeline for the transcript and the feature, so the order between them is asserted.
    const timeline: string[] = [];
    const relay = recordingRelay();
    host.attachRelay({
      attach: (key, correlationId) => {
        relay.attach(key, correlationId);
      },
      recordOwnerEvent: (key, body, opts) => {
        timeline.push(`${key}:${body.kind === 'session.status' ? body.status : body.kind}`);
        return relay.recordOwnerEvent(key, body, opts);
      },
    });
    host.onParked('cr-intake', (key, why) => {
      told.push({ key, why });
      timeline.push(`${key}:told ${why}`);
      return Promise.resolve();
    });

    const parked = await host.recover();

    expect(parked.map((row) => row.key).toSorted(byKey)).toEqual(
      [FEATURE_KEY, TICKET].toSorted(byKey),
    );
    expect(store.rows.get(TICKET)?.status).toBe('parked');
    expect(store.rows.get(FEATURE_KEY)?.status).toBe('parked');
    expect(told).toEqual([{ key: FEATURE_KEY, why: 'restart' }]);
    // 02 S1: every row it parks says `paused` on its transcript — a CR ticket's too — and the
    // feature is told only after, so its re-open lands after the `paused`, not under it.
    expect(relay.events.toSorted((a, b) => byKey(a.key, b.key))).toEqual(
      [FEATURE_KEY, TICKET].toSorted(byKey).map((key) => ({
        key,
        body: {
          kind: 'session.status',
          actor: 'system',
          status: 'paused',
          reason: 'api restarted',
        },
      })),
    );
    expect(timeline.indexOf(`${FEATURE_KEY}:paused`)).toBeLessThan(
      timeline.indexOf(`${FEATURE_KEY}:told restart`),
    );
  });

  it('after a restart, a `paused` that does not land is logged and the feature is still told', async () => {
    await store.markLive(FEATURE_KEY, {
      owner: featureOwner('cr-intake', INTAKE, CUSTOMER),
      maxBudgetUsd: 10,
    });
    host.attachRelay({
      attach: () => {
        // nothing to relay
      },
      recordOwnerEvent: () => Promise.reject(new Error('log down')),
    });
    const told: string[] = [];
    host.onParked('cr-intake', (key) => {
      told.push(key);
      return Promise.resolve();
    });

    const parked = await host.recover();

    expect(parked.map((row) => row.key)).toEqual([FEATURE_KEY]);
    expect(told).toEqual([FEATURE_KEY]);
  });

  describe("a feature's run is recorded under its owner", () => {
    let fakes: InMemoryStore;
    let traces: FakeAgentTraceRepository;

    beforeEach(() => {
      fakes = createInMemoryStore();
      traces = new FakeAgentTraceRepository();
      registerSessionTracker(new FakeSessionTracker(fakes));
      registerAgentTraceRepository(traces);
    });

    afterEach(() => {
      resetSessionTracker();
      resetAgentTraceRepository();
    });

    it('opens a session row for the owner, records each prompt as a turn, and ends the row with what the session spent', async () => {
      runner.setScript([
        sessionEvent.started('prov-1'),
        sessionEvent.text('Reading the work item.', 'a1'),
        sessionEvent.toolStarted('tu-1', 'Read', 'read src/a.ts', 'read'),
        { kind: 'tool.ended', actor: 'agent', refId: 'tu-1', outcome: 'ok' },
        sessionEvent.status('idle'),
        {
          kind: 'usage.tick',
          actor: 'system',
          scope: 'session',
          inputTokens: 900,
          outputTokens: 120,
          costUsd: 0.004,
        },
      ]);
      await host.open(featureInput());
      const session = runner.lastSession;
      const reading = drain(host, FEATURE_KEY);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();

      await host.close(FEATURE_KEY);
      await reading;
      for (let i = 0; i < 20; i += 1) await Promise.resolve();

      const rows = [...fakes.agentSessions.values()];
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        activityRecordId: null,
        owner: { kind: 'feature', feature: 'cr-intake', id: INTAKE, customerId: CUSTOMER },
        agentId: 'agent-1',
        status: 'success',
        tokensInput: 900,
        tokensOutput: 120,
        apiCostUsd: 0.004,
        // A Claude session keeps no record to name a route, and its model key
        // names no entry (llm-provider-design D15).
        provider: null,
        modelEntryId: null,
      });
      const turns = await traces.listTurnsByOwner('cr-intake', INTAKE);
      expect(turns).toHaveLength(1);
      expect(turns[0]).toMatchObject({ turnIndex: 1, agentSessionId: rows[0]?.id });
      expect(session?.closed).toBe(true);
    });

    it('records the requests the harness kept, priced by their route, and the session costs their sum', async () => {
      const priced: string[] = [];
      registerModelRequestPricer({
        price: ({ requests, route }) => {
          priced.push(`${String(route)}:${String(requests.length)}`);
          return Promise.resolve(
            requests.map(() => ({ costUsd: 0.002, costSource: 'charged' as const })),
          );
        },
      });
      runner.setScript([
        sessionEvent.started('prov-1'),
        sessionEvent.text('Done.', 'a1'),
        sessionEvent.status('idle'),
      ]);
      await host.open(featureInput());
      const session = runner.lastSession;
      if (session === undefined) throw new Error('no session');
      const request = {
        index: 1,
        prompt: 1,
        provider: 'openrouter',
        model: 'qwen',
        answeredModel: null,
        responseId: 'gen-1',
        stopReason: 'stop',
        uncachedInputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 5,
        toolCalls: [],
        retries: 0,
        startedAt: '2026-09-27T12:00:00.000Z',
        firstTokenAt: null,
        endedAt: '2026-09-27T12:00:01.000Z',
        error: null,
      };
      Object.assign(session, {
        recordedRequests: () =>
          Promise.resolve({ requests: [request, { ...request, index: 2 }], route: 'openrouter' }),
      });
      const reading = drain(host, FEATURE_KEY);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();

      await host.close(FEATURE_KEY);
      await reading;
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      resetModelRequestPricer();

      expect(priced).toEqual(['openrouter:2']);
      const requests = await traces.listRequestsByOwner('cr-intake', INTAKE);
      expect(requests.map((r) => [r.index, r.costUsd, r.costSource])).toEqual([
        [1, 0.002, 'charged'],
        [2, 0.002, 'charged'],
      ]);
      expect([...fakes.agentSessions.values()][0]?.apiCostUsd).toBe(0.004);
    });

    // llm-provider-design D15: the session is opened with its model key, not
    // its agent's row, so the entry is the one that key names.
    it('files the route its record names and the entry its model key names, on the session and every request', async () => {
      const entryId = '44444444-4444-4444-8444-444444444444';
      registerProviderRegistry(
        new FakeProviderRegistry({
          providers: [{ id: 'splash', kind: 'openai_compatible', baseURL: 'https://splash.test' }],
          entries: [
            {
              id: entryId,
              providerId: 'splash',
              servedName: 'qwen3.8-27b',
              label: 'Qwen3.8',
              family: 'qwen',
              contextWindow: 131_072,
            },
          ],
        }),
      );
      runner.setScript([
        sessionEvent.started('prov-1'),
        sessionEvent.text('Done.', 'a1'),
        sessionEvent.status('idle'),
      ]);
      const base = featureInput();
      await host.open({
        ...base,
        harness: 'dsh',
        params: { ...base.params, model: 'splash/qwen3.8-27b', authMode: 'none' },
      });
      const session = runner.lastSession;
      if (session === undefined) throw new Error('no session');
      const request = {
        index: 1,
        prompt: 1,
        provider: 'splash',
        model: 'qwen3.8-27b',
        answeredModel: null,
        responseId: 'chatcmpl-1',
        stopReason: 'stop',
        uncachedInputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 5,
        toolCalls: [],
        retries: 0,
        startedAt: '2026-10-01T12:00:00.000Z',
        firstTokenAt: null,
        endedAt: '2026-10-01T12:00:01.000Z',
        error: null,
      };
      Object.assign(session, {
        recordedRequests: () =>
          Promise.resolve({ requests: [request, { ...request, index: 2 }], route: 'splash' }),
      });
      const reading = drain(host, FEATURE_KEY);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();

      await host.close(FEATURE_KEY);
      await reading;
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      resetProviderRegistry();

      expect([...fakes.agentSessions.values()][0]).toMatchObject({
        model: 'splash/qwen3.8-27b',
        provider: 'splash',
        modelEntryId: entryId,
      });
      expect(traces.requests.map((r) => [r.index, r.provider, r.modelEntryId])).toEqual([
        [1, 'splash', entryId],
        [2, 'splash', entryId],
      ]);
    });

    it("records nothing of a CR ticket's session: it keeps its own record", async () => {
      runner.setScript([sessionEvent.started('prov-1'), sessionEvent.text('Designing.', 'a1')]);
      await host.open(crInput());
      const reading = drain(host, TICKET);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();

      await host.close(TICKET);
      await reading;

      expect(fakes.agentSessions.size).toBe(0);
      expect(traces.rows).toHaveLength(0);
    });
  });
});
