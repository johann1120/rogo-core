// Phase 3 — the Socket.IO bridge relay logic, tested behind a FAKE transport and
// the FAKE AgentSessionRunner driving the real orchestrator. No live socket, no
// SDK. Asserts:
//   - every SessionEvent kind is relayed to the right room, in order, stamped
//     with the seq the log assigned;
//   - the OWNER's own turn is written to the log and echoed before dispatch
//     (the "typing does nothing" bug, agent-session Phase A) — since
//     02-base-conversation A3 by the base conversation, the one echo point, which
//     every socket message goes through (wired here over the session's own host);
//   - an inbound client message routes to the correct accessor;
//   - a terminal `session.status` ends the room (and detaches the relay);
//   - the bridge is the SINGLE consumer of events() (a second attach is a no-op).

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CR_STEP_TOOLSETS } from '../../../src/agent-execution/core/conversations/purposes/cr-step.js';
import { ConversationToolsetsService } from '../../../src/agent-execution/core/conversations/toolsets.js';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import { getAgentSessionLog } from '../../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import type {
  SessionEvent,
  SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import type {
  IAgentSessionService,
  ParkReason,
} from '../../../src/agent-execution/core/ports/AgentSessionService.port.js';
import { getConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { resetConversations } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import { registerConversationToolsets } from '../../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import type {
  AgentSessionBacklogProvider,
  AgentSessionClientMessage,
  AgentSessionInboundHandler,
  AgentSessionTransport,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import {
  AgentSessionBridge,
  roomForTicket,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { AgentSessionService } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { createInteractiveHost } from '../../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { getLogger } from '../../../src/logger.js';
import { FakeGrants } from '../../../src/organization/core/ports/__fakes__/FakeGrants.js';
import { registerGrants } from '../../../src/organization/core/ports/Grants.port.js';
import { registerSubjectResolvers } from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeFlightRecorder } from '../../../src/shared/core/ports/__fakes__/FakeFlightRecorder.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { wireConversationBase } from '../../_helpers/conversation-base.js';
import { sessionEvent } from '../../_helpers/session-events.js';
import { withInMemorySessionLeases } from '../../_helpers/session-leases.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

withInMemorySessionLeases();

// Every bridge in this file gets its own log, so a suite's transcript cannot
// leak into the next one.
function newLog(): FakeAgentSessionLog {
  return new FakeAgentSessionLog(createInMemoryStore());
}

const ACTIVITY = 'solution_architect';
const SDK_AGENT_ID = '00000000-0000-4000-8000-0000000000aa';
const TICKET = 'ticket-1';
const CORR = 'corr_ticket-1';
const OWNER = 'auth0|owner';

// Captures relayed events per room + lets a test push an inbound client message
// to whatever handler the bridge registered for a ticket.
class FakeTransport implements AgentSessionTransport {
  public readonly emitted: { room: string; event: SessionEvent }[] = [];
  public readonly endedRooms: string[] = [];
  private inbound?: AgentSessionInboundHandler;
  // The bridge's tail provider, captured via setBacklogProvider so a test can
  // simulate a (re)joining socket catching up from the log.
  private backlogProvider?: AgentSessionBacklogProvider;

  emit(room: string, event: SessionEvent): void {
    this.emitted.push({ room, event });
  }

  get kinds(): string[] {
    return this.emitted.map((e) => e.event.kind);
  }

  // The most recent relayed event (e.g. to read a synthetic error's reason).
  get lastEmitted(): { room: string; event: SessionEvent } | undefined {
    return this.emitted.at(-1);
  }

  // The status values of every relayed `session.status`, in order — the
  // lifecycle is now one kind with many statuses, so kinds alone say little.
  get statuses(): string[] {
    return this.emitted
      .map((e) => e.event)
      .filter((e) => e.kind === 'session.status')
      .map((e) => e.status);
  }

  setInboundHandler(handler: AgentSessionInboundHandler): void {
    this.inbound = handler;
  }

  endRoom(room: string): void {
    this.endedRooms.push(room);
  }

  setBacklogProvider(provider: AgentSessionBacklogProvider): void {
    this.backlogProvider = provider;
  }

  // Test helper: deliver an inbound message as if a socket in the room emitted it. Returns what
  // the bridge answered (a refusal for that socket, or null).
  deliver(
    ticketId: string,
    message: AgentSessionClientMessage,
  ): Promise<{ code: string; message: string } | null> {
    return this.inbound?.(ticketId, message, { sub: OWNER }) ?? Promise.resolve(null);
  }

  // Test helper: simulate a socket (re)joining — pull the tail for the ticket
  // (mirrors how the real SocketIOAgentSessionTransport catches the joining
  // socket up, and only that socket). `lastSeq` given ⇒ only what it missed.
  async simulateJoin(ticketId: string, lastSeq?: number): Promise<SessionEvent[]> {
    return (await this.backlogProvider?.(ticketId, lastSeq)) ?? [];
  }
}

function seedTicket(harness: TestHarness): void {
  registerSubjectResolvers({
    ticketId: (id) => Promise.resolve(id === TICKET ? { customerId: TEST_IDS.customerId } : null),
  });
  const now = new Date('2026-06-22T00:00:00.000Z');
  harness.store.agents.set(SDK_AGENT_ID, {
    id: SDK_AGENT_ID,
    name: 'claude-sdk-interactive',
    description: 'Steerable SDK session agent.',
    type: 'model',
    family: 'anthropic',
    harness: 'claude_code',
    model: 'claude-sonnet-5',
    mode: 'auto_session',
    effort: null,
    maxBudgetUsd: 10,
    taskBudgetTokens: null,
    permissionMode: null,
    authMode: 'subscription',
    contextWindow: null,
    configuration: {},
    isActive: true,
    createdAt: now,
    updatedAt: now,
  });
  harness.store.activityAgents.set('aa-sdk', {
    id: 'aa-sdk',
    activityType: ACTIVITY,
    agentId: SDK_AGENT_ID,
    scopeLevel: 'repository',
    scopeId: TEST_IDS.repositoryId,
    assuranceLevel: null,
    source: 'operator',
    clientId: null,
    customerId: null,
    repositoryId: TEST_IDS.repositoryId,
    changeRequestId: null,
    panelMemberIds: [],
    createdAt: now,
    updatedAt: now,
  });
  const ticket: InteractiveTicketRow = {
    id: TICKET,
    changeRequestId: 'cr-1',
    phaseId: null,
    activityType: ACTIVITY,
    activityRecordId: 'record-1',
    kind: 'auto_session',
    status: 'pending',
    outcome: null,
    comments: null,
    crNumber: 7,
    crSlug: 'demo',
    repositoryId: TEST_IDS.repositoryId,
    worktreePath: '/data/wt/cr-1',
    branch: 'feature/cr-1-design-the-thing',
    promptSeed: 'Design the thing.',
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-1',
    createdAt: now,
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(TICKET, ticket);
}

// The ticket resolved: its `cr_step` conversation is closed, so a terminal ends its room (02 S2).
function resolveTicket(harness: TestHarness): void {
  const ticket = harness.store.interactiveTickets.get(TICKET);
  if (ticket === undefined) throw new Error('no ticket');
  harness.store.interactiveTickets.set(TICKET, { ...ticket, status: 'resolved' });
}

// Poll until a predicate holds (the relay drains events() on the microtask
// queue, so we let it catch up rather than racing it).
async function until(predicate: () => boolean, ticks = 50): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    if (predicate()) return;
    await Promise.resolve();
  }
}

// A no-op IAgentSessionService whose accessors are never expected to be called —
// the relay-failure test overrides only events() and asserts the catch/finally
// path, so every other method throws if the relay touches it unexpectedly.
// The Phase 11 park/idle surface is inert but recorded: the bridge registers a
// park listener in its constructor, touches on activity, and parks a failed
// relay, and the tests assert on `parked`.
function unexpectedAccessor(): never {
  throw new Error('stubOrchestrator: unexpected accessor call');
}
function noop(): void {
  /* inert */
}
const noParkedRecord = undefined;
type StubOrchestrator = IAgentSessionService & {
  parked: { ticketId: string; reason: ParkReason }[];
};
function stubOrchestrator(): StubOrchestrator {
  const parked: { ticketId: string; reason: ParkReason }[] = [];
  return {
    parked,
    startForTicket: unexpectedAccessor,
    sessionFor: unexpectedAccessor,
    events: unexpectedAccessor,
    sendMessage: unexpectedAccessor,
    answerPermission: unexpectedAccessor,
    answerOwnerQuestion: unexpectedAccessor,
    interrupt: unexpectedAccessor,
    submit: unexpectedAccessor,
    cancel: unexpectedAccessor,
    sessionIdFor: unexpectedAccessor,
    hasSession: () => false,
    enumerate: () => [],
    park: (ticketId: string, reason: ParkReason): Promise<void> => {
      parked.push({ ticketId, reason });
      return Promise.resolve();
    },
    isParked: () => false,
    parkedFor: () => noParkedRecord,
    touch: noop,
    idleTimerActive: () => false,
    onParked: () => noop,
  };
}

describe('AgentSessionBridge — relay (Phase 3)', () => {
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  let orchestrator: AgentSessionService;
  let transport: FakeTransport;
  let bridge: AgentSessionBridge;
  const logger: Logger = getLogger();

  beforeEach(() => {
    harness = buildTestApp();
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    const hosted = new HostedSessions(logger, 10, 0);
    orchestrator = new AgentSessionService(logger, 10, 0, createInteractiveHost(), hosted);
    transport = new FakeTransport();
    // Idle timeout 0 (disabled) for the relay tests — the idle-reclaim suite
    // builds its own bridge with a real timeout under fake timers.
    const log = newLog();
    bridge = new AgentSessionBridge(orchestrator, transport, () => logger, log);
    // The base conversation over the host the ticket's session lives in, as production wires it.
    hosted.attachRelay(bridge);
    wireConversationBase({ host: hosted, log, room: bridge });
    seedTicket(harness);
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionRunner();
  });

  it("relays every event kind to the ticket room in order, then ends a closed conversation's room on the terminal", async () => {
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.delta('th'),
      sessionEvent.text('thinking'),
      sessionEvent.toolStarted('t1', 'Edit'),
      sessionEvent.toolEnded('t1', 'edited'),
      sessionEvent.permissionRequested('t2', 'Bash'),
      sessionEvent.ended(),
    ]);
    await orchestrator.startForTicket(TICKET);
    // A resolved ticket: the conversation is closed, so its room ends with the session (02 S2).
    resolveTicket(harness);
    bridge.attach(TICKET, CORR);

    const room = roomForTicket(TICKET);
    await until(() => transport.endedRooms.includes(room) && transport.statuses.includes('ended'));

    expect(transport.kinds).toEqual([
      'session.status', // started
      'session.status', // thinking (fake-injected lifecycle)
      'agent.text.delta',
      'agent.text',
      'tool.started',
      'tool.ended',
      'permission.requested',
      'session.status', // idle
      'session.status', // ended
    ]);
    expect(transport.statuses).toEqual(['started', 'thinking', 'idle', 'ended']);
    expect(transport.emitted.every((e) => e.room === room)).toBe(true);

    // The transient delta is emitted but NOT logged: seq 0 marks it, and the
    // persisted events carry a gapless 1..n so a client can page.
    const seqs = transport.emitted.map((e) => e.event.seq);
    expect(seqs).toEqual([1, 2, 0, 3, 4, 5, 6, 7, 8]);
    const logged = await transport.simulateJoin(TICKET, 0);
    expect(logged.map((e) => e.kind)).not.toContain('agent.text.delta');
    expect(logged.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(transport.endedRooms).toEqual([room]);
    // Relay detached on terminal — re-attach is possible.
    expect(bridge.isAttached(TICKET)).toBe(false);

    // Two observers, one stream: the bridge drained EVERY scripted event above
    // (via events()) WHILE the orchestrator's own onClosed() watcher reconciled
    // the registry independently — they coexist without competing for items. Let
    // the reconciliation microtask settle, then assert the session is gone.
    await runner.lastSession?.onClosed();
    await Promise.resolve();
    expect(orchestrator.hasSession(TICKET)).toBe(false);
  });

  it("ends a closed conversation's room on a terminal error status", async () => {
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.errored('sdk crashed')]);
    await orchestrator.startForTicket(TICKET);
    resolveTicket(harness);
    bridge.attach(TICKET, CORR);

    const room = roomForTicket(TICKET);
    await until(() => transport.endedRooms.includes(room));
    expect(transport.statuses).toEqual(['started', 'thinking', 'idle', 'error']);
    expect(transport.endedRooms).toEqual([room]);
  });

  it.each([
    ['ended', sessionEvent.ended()],
    ['error', sessionEvent.errored('sdk crashed')],
  ])('keeps the room of a conversation still open on a terminal %s: the relay detaches, viewers stay (02 S2)', async (status, terminal) => {
    runner.setScript([sessionEvent.started('sdk-1'), terminal]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);

    await until(() => transport.statuses.includes(status) && !bridge.isAttached(TICKET));
    expect(transport.statuses.at(-1)).toBe(status);
    expect(bridge.isAttached(TICKET)).toBe(false);
    // Give the room check its turn: the pending ticket is an open conversation.
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
    expect(transport.endedRooms).toEqual([]);
  });

  it('ends the room on a terminal when no base conversation is wired: nothing says it is open', async () => {
    resetConversations();
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.ended()]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    const room = roomForTicket(TICKET);
    await until(() => transport.endedRooms.includes(room));
    expect(transport.endedRooms).toEqual([room]);
  });

  it('routes inbound client messages: words and interrupt through the base, permission to the session', async () => {
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.permissionRequested('tool-allow', 'Edit'),
      sessionEvent.permissionRequested('tool-deny', 'Bash'),
    ]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);

    // Let the relay drain the two permission requests so the session registers
    // them as outstanding before we answer.
    await until(() => transport.kinds.filter((k) => k === 'permission.requested').length === 2);

    void transport.deliver(TICKET, { kind: 'user_message', text: 'use TypeScript' });
    void transport.deliver(TICKET, {
      kind: 'permission',
      toolUseId: 'tool-allow',
      decision: 'allow',
    });
    void transport.deliver(TICKET, {
      kind: 'permission',
      toolUseId: 'tool-deny',
      decision: 'deny',
      message: 'too risky',
    });
    void transport.deliver(TICKET, { kind: 'interrupt' });
    // The user_message path now writes the owner's turn to the log before it
    // dispatches, so it settles a tick later than the others.
    await until(() => (runner.lastSession?.sentUserMessages.length ?? 0) === 1, 5000);
    await until(() => (runner.lastSession?.interruptCount ?? 0) === 1, 5000);

    const session = runner.lastSession;
    expect(session?.sentUserMessages).toEqual(['use TypeScript']);
    expect(session?.permissionAnswers).toEqual([
      { toolUseId: 'tool-allow', decision: 'allow' },
      { toolUseId: 'tool-deny', decision: 'deny', message: 'too risky' },
    ]);
    expect(session?.interruptCount).toBe(1);
  });

  // 11 R5.2: a CR step's start mounts the `cr_step` purpose's toolsets for the person who opened it.
  it('a CR step’s start mounts its Rogo toolsets for the person who opens it', async () => {
    registerConversationToolsets(
      new ConversationToolsetsService({
        access: getConversationAccess,
        log: getAgentSessionLog,
      }),
    );
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET, undefined, OWNER);
    const opened = runner.opened[0];
    expect(opened?.toolsets?.map((server) => server.serverName)).toEqual(['rogo-cr', 'rogo-ops']);
    expect(opened?.allowedTools).toEqual(
      expect.arrayContaining(CR_STEP_TOOLSETS.map((ref) => `mcp__${ref.toolset}__${ref.tool}`)),
    );
    expect(opened?.systemPromptAppend).toContain('Rogo tools you may call');
  });

  it('a CR step’s start with no mount registered: today’s params', async () => {
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    const opened = runner.opened[0];
    expect(opened?.toolsets).toBeUndefined();
    expect((opened?.allowedTools ?? []).some((name) => name.startsWith('mcp__rogo-'))).toBe(false);
  });

  // 12 A2: a reader of the room is not a writer — a `permission` answer or an `interrupt` from a
  // person who may only read is refused to that socket, and nothing reaches the session.
  it('refuses a reader’s permission answer and interrupt; a writer’s reach the session', async () => {
    const grants = new FakeGrants().grant(OWNER, 'viewer', '*');
    registerGrants(grants);
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.permissionRequested('tool-allow', 'Edit'),
    ]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.kinds.includes('permission.requested'));

    const allowed = await transport.deliver(TICKET, {
      kind: 'permission',
      toolUseId: 'tool-allow',
      decision: 'allow',
    });
    expect(allowed).toEqual({
      code: 'FORBIDDEN',
      message: 'You don’t have permission to do that here.',
    });
    expect(await transport.deliver(TICKET, { kind: 'interrupt' })).toMatchObject({
      code: 'FORBIDDEN',
    });
    const session = runner.lastSession;
    expect(session?.permissionAnswers).toEqual([]);
    expect(session?.interruptCount).toBe(0);

    grants.grant(OWNER, 'engineer', '*');
    expect(
      await transport.deliver(TICKET, {
        kind: 'permission',
        toolUseId: 'tool-allow',
        decision: 'allow',
      }),
    ).toBeNull();
    expect(await transport.deliver(TICKET, { kind: 'interrupt' })).toBeNull();
    expect(session?.permissionAnswers).toEqual([{ toolUseId: 'tool-allow', decision: 'allow' }]);
    expect(session?.interruptCount).toBe(1);

    // Revoked once joined: the next steer is refused, read fresh.
    grants.revokeAll(OWNER);
    expect(await transport.deliver(TICKET, { kind: 'interrupt' })).toMatchObject({
      code: 'NOT_FOUND',
    });
    expect(session?.interruptCount).toBe(1);
  });

  it('owner_answer goes through the base: echoed once, answered on the session; a closed batch lets messages steer again', async () => {
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.questions('stc_1', [{ id: 'q1' }]),
    ]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.kinds.includes('agent.questions'));

    expect(
      await transport.deliver(TICKET, {
        kind: 'owner_answer',
        toolUseId: 'stc_1',
        answers: [{ questionId: 'q1', optionId: 'opt-a' }],
      }),
    ).toBe(null);
    expect(transport.kinds.filter((k) => k === 'owner.answer')).toHaveLength(1);
    expect(transport.emitted.find((e) => e.event.kind === 'owner.answer')?.event).toMatchObject({
      questionBatchId: 'stc_1',
      answers: [{ questionId: 'q1', optionId: 'opt-a' }],
      partial: false,
      by: OWNER,
    });

    // Every question is answered, so the batch is closed: plain text steers again.
    await transport.deliver(TICKET, { kind: 'user_message', text: 'also tighten the wording' });
    expect(runner.lastSession?.sentUserMessages).toEqual(['also tighten the wording']);
    // An answer to a batch that is no longer open is refused, for the sending socket only.
    expect(
      await transport.deliver(TICKET, {
        kind: 'owner_answer',
        toolUseId: 'stc_1',
        answers: [{ questionId: 'q1', optionId: 'opt-b' }],
      }),
    ).toMatchObject({ code: 'NO_OPEN_BATCH' });
  });

  it("echoes the owner's own message back to the room and writes it to the log", async () => {
    // The CR-2 bug: `user_message` was fire-and-forget — never written, never
    // echoed — so typing looked like it did nothing. It is a turn now.
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.kinds.includes('session.status'));

    void transport.deliver(TICKET, {
      kind: 'user_message',
      text: 'add a license file',
      clientId: 'c-1',
    });
    await until(() => transport.kinds.includes('owner.text'));

    const echoed = transport.emitted.at(-1)?.event;
    if (echoed?.kind !== 'owner.text') throw new Error('expected the owner turn');
    expect(echoed.text).toBe('add a license file');
    expect(echoed.actor).toBe('owner');
    // The composer's optimistic row reconciles on this, not on a client fake.
    expect(echoed.clientId).toBe('c-1');
    // …and the session still got the steer.
    await until(() => (runner.lastSession?.sentUserMessages.length ?? 0) === 1);
    expect(runner.lastSession?.sentUserMessages).toEqual(['add a license file']);

    // It is in the transcript, so a reload sees it.
    const replayed = await transport.simulateJoin(TICKET);
    expect(replayed.map((e) => e.kind)).toContain('owner.text');
  });

  it('carries the composer priority through to the session (steer vs queue)', async () => {
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.emitted.length > 0);

    void transport.deliver(TICKET, {
      kind: 'user_message',
      text: 'after this turn',
      priority: 'next',
    });
    await until(() => (runner.lastSession?.sentUserMessages.length ?? 0) === 1, 80);

    const stored = await transport.simulateJoin(TICKET);
    const owner = stored.find((event) => event.kind === 'owner.text');
    if (owner?.kind !== 'owner.text') throw new Error('the owner turn should be in the log');
    expect(owner.priority).toBe('next');
  });

  it('reports what the session is waiting on, so a late joiner needs no history', async () => {
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.emitted.length > 0);

    // A question card is asked by a session TOOL, so drive the tool host the way the real adapter
    // does.
    runner.lastSession?.pushEvent(
      sessionEvent.questions('stc_1', [{ id: 'q1', question: 'Which one?' }]),
    );
    runner.lastSession?.pushEvent({
      kind: 'session.status',
      actor: 'system',
      status: 'waiting_owner',
      waitingOn: [{ kind: 'question', refId: 'stc_1' }],
    });
    await until(() => transport.kinds.includes('agent.questions'), 80);
    await until(() => transport.statuses.includes('waiting_owner'), 80);

    const stored = await transport.simulateJoin(TICKET);
    const status = stored.findLast((event) => event.kind === 'session.status');
    if (status?.kind !== 'session.status') throw new Error('expected a status in the log');
    expect(status.status).toBe('waiting_owner');
    expect(status.waitingOn).toEqual([{ kind: 'question', refId: 'stc_1' }]);
  });

  it('groups an owner turn and the agent reply that follows under one turnId', async () => {
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.kinds.includes('session.status'));
    const beforeTurn = transport.emitted.at(-1)?.event.turnId;

    void transport.deliver(TICKET, { kind: 'user_message', text: 'go' });
    await until(() => transport.kinds.includes('owner.text'));
    const ownerTurn = transport.emitted.at(-1)?.event.turnId;

    // A typed steer opens a new turn; the pre-message events are in the old one.
    expect(ownerTurn).not.toBe(beforeTurn);
    runner.lastSession?.pushEvent(sessionEvent.text('done'));
    await until(() => transport.kinds.includes('agent.text'));
    expect(transport.emitted.at(-1)?.event.turnId).toBe(ownerTurn);
  });

  it("writes an answer as the owner's turn, quoting the option chosen", async () => {
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.questions('stc_1', [{ id: 'q1' }, { id: 'q2' }]),
    ]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    await until(() => transport.kinds.includes('agent.questions'));

    void transport.deliver(TICKET, {
      kind: 'owner_answer',
      toolUseId: 'stc_1',
      answers: [{ questionId: 'q1', optionId: 'opt-b' }],
    });
    await until(() => transport.kinds.includes('owner.answer'));

    const answer = transport.emitted.at(-1)?.event;
    if (answer?.kind !== 'owner.answer') throw new Error('expected the owner answer');
    expect(answer.questionBatchId).toBe('stc_1');
    expect(answer.answers).toEqual([{ questionId: 'q1', optionId: 'opt-b' }]);
    // q2 is still open, so the batch is only partially answered.
    expect(answer.partial).toBe(true);
  });

  it('keeps the turn clock across attaches, and continues the transcript after a restart', async () => {
    const log = newLog();
    const own = new AgentSessionBridge(orchestrator, new FakeTransport(), () => logger, log);
    await own.recordOwnerEvent(TICKET, sessionEvent.text('one'), { opensTurn: true });
    await own.recordOwnerEvent(TICKET, sessionEvent.text('two'), { opensTurn: true });
    // An attach (a re-open) no longer restarts the numbering.
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    own.attach(TICKET, CORR);
    await own.recordOwnerEvent(TICKET, sessionEvent.text('three'), { opensTurn: true });
    // A bridge with no clock for the key (the api restarted) starts from the transcript's last turn.
    const restarted = new AgentSessionBridge(orchestrator, new FakeTransport(), () => logger, log);
    await restarted.recordOwnerEvent(TICKET, sessionEvent.text('four'), { opensTurn: true });
    await restarted.recordOwnerEvent(TICKET, sessionEvent.text('same turn'));

    const turns = (await log.readSince(TICKET, 0))
      .filter((e) => e.kind === 'agent.text')
      .map((e) => e.turnId);
    expect(turns).toEqual(['t1', 't2', 't3', 't4', 't4']);
  });

  it('recordOwnerEvent throws when the event does not land, and emits nothing', async () => {
    const log = newLog();
    vi.spyOn(log, 'append').mockRejectedValue(new Error('the database is down'));
    const failing = new FakeTransport();
    const own = new AgentSessionBridge(orchestrator, failing, () => logger, log);
    await expect(own.recordOwnerEvent(TICKET, sessionEvent.text('lost'))).rejects.toThrow(
      'the database is down',
    );
    expect(failing.emitted).toEqual([]);
  });

  it('is the single consumer: a second attach is a no-op (one events() drain)', async () => {
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.ended()]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    // A second attach must NOT start a second events() iterator (which the fake
    // would throw on). It is silently ignored.
    expect(() => {
      bridge.attach(TICKET, CORR);
    }).not.toThrow();

    await until(() => transport.statuses.includes('ended') && !bridge.isAttached(TICKET));
    expect(transport.statuses).toEqual(['started', 'thinking', 'idle', 'ended']);
  });

  it('on a mid-stream events() failure: emits a synthetic error to the room, keeps it, and detaches', async () => {
    // The catch path in relay() handles the iterator ITSELF rejecting (e.g. the
    // SDK adapter crashing) — distinct from a scripted terminal `error` event,
    // which flows through the normal for-await path. The fake runner cannot make
    // events() reject, so we drive the bridge with a stub orchestrator whose
    // stream yields one event then throws.
    const boom = new Error('adapter crashed mid-stream');
    const failingOrchestrator: StubOrchestrator = {
      ...stubOrchestrator(),
      events: (): AsyncIterable<SessionEventBody> => ({
        [Symbol.asyncIterator]: () => {
          let i = 0;
          return {
            next: (): Promise<IteratorResult<SessionEventBody>> => {
              i += 1;
              if (i === 1) {
                return Promise.resolve({ value: sessionEvent.text('one'), done: false });
              }
              return Promise.reject(boom);
            },
          };
        },
      }),
    };

    const failingBridge = new AgentSessionBridge(
      failingOrchestrator,
      transport,
      () => logger,
      newLog(),
    );
    failingBridge.attach(TICKET, CORR);

    await until(() => failingOrchestrator.parked.length === 1);

    // The first event reached the room, then a synthetic error status carrying
    // the crash reason — the client's only signal the backend died. The error is
    // LOGGED too, so "why did this die" survives. The room stays (02 S2): the
    // next message re-opens the session and its viewers hear it.
    expect(transport.kinds).toEqual(['agent.text', 'session.status']);
    const errored = transport.lastEmitted?.event;
    if (errored?.kind !== 'session.status') throw new Error('expected a status');
    expect(errored.status).toBe('error');
    expect(errored.reason).toBe('adapter crashed mid-stream');
    expect(transport.endedRooms).toEqual([]);
    // The relay detached on the crash — a re-open is not blocked by a stuck relay.
    expect(failingBridge.isAttached(TICKET)).toBe(false);
    // Phase 11 — and the live session behind the dead relay was PARKED (not
    // cancelled, not leaked): the SDK process goes, the resume anchor stays.
    expect(failingOrchestrator.parked).toEqual([{ ticketId: TICKET, reason: 'relay_failed' }]);
  });
});

// A controllable orchestrator for the catch-up suite: events() parks (yields
// nothing) until cancel() is called, then completes the stream — mirroring the
// real cancel→teardown→close→stream-completes chain. push() lets a test relay an
// arbitrary outbound event mid-session. The Phase 11 park/idle surface is inert
// here — the idle suite below drives the REAL orchestrator.
class ControllableOrchestrator implements IAgentSessionService {
  public cancelCount = 0;
  private readonly buffered: SessionEventBody[] = [];
  private completed = false;
  // Resolved each time there is fresh work (a push) or the stream completes
  // (a cancel), so the async-generator below unparks.
  private wake: (() => void) | undefined;

  startForTicket = unexpectedAccessor;
  sessionFor = unexpectedAccessor;
  sendMessage(): Promise<void> {
    return Promise.resolve();
  }
  answerPermission(): Promise<void> {
    return Promise.resolve();
  }
  answerOwnerQuestion(): Promise<void> {
    return Promise.resolve();
  }
  interrupt(): Promise<void> {
    return Promise.resolve();
  }
  submit = unexpectedAccessor;
  sessionIdFor(): string | undefined {
    return undefined;
  }

  hasSession(): boolean {
    return !this.completed;
  }

  enumerate(): { ticketId: string }[] {
    return [];
  }

  cancel(): Promise<void> {
    this.cancelCount += 1;
    this.completed = true;
    this.signal();
    return Promise.resolve();
  }

  park(): Promise<void> {
    return Promise.resolve();
  }
  isParked(): boolean {
    return false;
  }
  parkedFor(): undefined {
    return noParkedRecord;
  }
  touch(): void {
    /* no idle clock here */
  }
  idleTimerActive(): boolean {
    return false;
  }
  onParked(): () => void {
    return noop;
  }

  // Relay one or more outbound events to the bridge's for-await loop, in order.
  push(...events: SessionEventBody[]): void {
    this.buffered.push(...events);
    this.signal();
  }

  async *events(): AsyncGenerator<SessionEventBody> {
    for (;;) {
      const next = this.buffered.shift();
      if (next) {
        yield next;
        continue;
      }
      if (this.completed) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private signal(): void {
    const wake = this.wake;
    this.wake = undefined;
    wake?.();
  }
}

describe('AgentSessionBridge — idle reclaim (Phase 11: the orchestrator parks)', () => {
  // The idle clock and the park live in the REAL orchestrator now; the bridge
  // only touches the clock on activity and hears about the park. So this suite
  // drives AgentSessionService over the fake runner under fake timers — a
  // session that says hello and then produces nothing.
  const logger: Logger = getLogger();
  const IDLE = 900_000;
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  // The host's rows: where a parked session's resume anchor is kept.
  let anchors: InMemoryHostedSessionStore;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = buildTestApp();
    anchors = new InMemoryHostedSessionStore();
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    seedTicket(harness);
  });
  afterEach(() => {
    vi.useRealTimers();
    resetAllPorts();
    resetAgentSessionRunner();
  });

  async function openIdle(idleTimeoutMs: number): Promise<{
    orchestrator: AgentSessionService;
    transport: FakeTransport;
    bridge: AgentSessionBridge;
  }> {
    const orchestrator = new AgentSessionService(
      logger,
      10,
      idleTimeoutMs,
      createInteractiveHost(),
      new HostedSessions(logger, 10, idleTimeoutMs, anchors),
    );
    const transport = new FakeTransport();
    const bridge = new AgentSessionBridge(orchestrator, transport, () => logger, newLog());
    runner.setScript([sessionEvent.started('sdk-1')]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);
    // Let the relay drain the scripted 'started' + the fake's 'thinking'.
    await until(() => transport.statuses.includes('thinking'));
    return { orchestrator, transport, bridge };
  }

  it('fires after idleTimeoutMs of no activity: paused to room, session parked (anchor kept), relay detached, room kept, timer cleared', async () => {
    const { orchestrator, transport, bridge } = await openIdle(IDLE);
    const room = roomForTicket(TICKET);
    expect(orchestrator.idleTimerActive(TICKET)).toBe(true);

    // Just shy of the timeout: nothing fires yet.
    await vi.advanceTimersByTimeAsync(IDLE - 1);
    expect(orchestrator.isParked(TICKET)).toBe(false);
    expect(runner.lastSession?.closed).toBe(false);
    expect(transport.statuses).not.toContain('paused');

    // Crossing the threshold fires once: 'paused' to the room + park. Paused
    // rather than error, because the ticket stays pending and re-openable.
    await vi.advanceTimersByTimeAsync(1);
    await until(() => transport.statuses.includes('paused'));
    const paused = transport.emitted.find(
      (e) => e.event.kind === 'session.status' && e.event.status === 'paused',
    );
    if (paused?.event.kind !== 'session.status') throw new Error('expected a status');
    expect(paused.event.reason).toBe('session closed: idle timeout');
    // Exactly ONE, and it targets the ROOM (so every observer / a reconnecting
    // client sees why the session died) — not socket-scoped.
    expect(transport.statuses.filter((st) => st === 'paused')).toHaveLength(1);
    expect(paused.room).toBe(room);

    // Parked, not cancelled: the SDK process is gone, the resume anchor stays.
    expect(runner.lastSession?.closed).toBe(true);
    expect(orchestrator.hasSession(TICKET)).toBe(false);
    expect(orchestrator.isParked(TICKET)).toBe(true);
    expect(orchestrator.parkedFor(TICKET)?.reason).toBe('idle');
    expect(anchors.rows.get(TICKET)?.providerSessionId).toBe('sdk-1');

    // The relay ended; the room did not (02 S2): its viewers stay, and the
    // next message's re-open reaches them with no rejoin.
    await until(() => !bridge.isAttached(TICKET));
    expect(bridge.isAttached(TICKET)).toBe(false);
    expect(transport.endedRooms).toEqual([]);

    // The timer is cleared — no second fire, no second pause, ever.
    expect(orchestrator.idleTimerActive(TICKET)).toBe(false);
    await vi.advanceTimersByTimeAsync(IDLE * 3);
    expect(transport.statuses.filter((st) => st === 'paused')).toHaveLength(1);
  });

  it('still tears down the relay when the park REJECTS (no parked relay), and keeps the room', async () => {
    // A session whose close() REJECTS: the events() stream never completes,
    // so the relay's for-await never ends and its finally (detach + endRoom)
    // never runs — the park listener must end the relay itself.
    const { orchestrator, transport, bridge } = await openIdle(IDLE);
    const session = runner.lastSession;
    if (!session) throw new Error('no session');
    vi.spyOn(session, 'close').mockRejectedValue(new Error('close exploded'));
    const room = roomForTicket(TICKET);

    await vi.advanceTimersByTimeAsync(IDLE);
    await until(() => !bridge.isAttached(TICKET));
    expect(bridge.isAttached(TICKET)).toBe(false);
    expect(transport.endedRooms).toEqual([]);
    // The paused status still reached the room first.
    const last = transport.lastEmitted;
    expect(last?.room).toBe(room);
    if (last?.event.kind !== 'session.status') throw new Error('expected a status');
    expect(last.event.status).toBe('paused');
    expect(last.event.reason).toBe('session closed: idle timeout');
    // The registry slot is freed regardless of the failed close.
    expect(orchestrator.hasSession(TICKET)).toBe(false);
    expect(orchestrator.isParked(TICKET)).toBe(true);
  });

  it('a shutdown park writes `paused` too; a failed relay park writes none (02 S1)', async () => {
    const { orchestrator, transport } = await openIdle(0);
    await orchestrator.park(TICKET, 'shutdown');
    await until(() => transport.statuses.includes('paused'));
    const paused = transport.emitted.filter(
      (e) => e.event.kind === 'session.status' && e.event.status === 'paused',
    );
    expect(paused.map((e) => (e.event.kind === 'session.status' ? e.event.reason : null))).toEqual([
      'session closed: Rogo is restarting',
    ]);

    // A failed relay's park: its own catch wrote the `error`, which stays the latest status.
    const second = await openIdle(0);
    await second.orchestrator.park(TICKET, 'relay_failed');
    await until(() => second.orchestrator.isParked(TICKET));
    expect(second.transport.statuses).not.toContain('paused');
  });

  it('the close a park causes is not relayed: the transcript stays on `paused`, never `ended` (02 by-hand)', async () => {
    const { transport } = await openIdle(IDLE);
    // A real harness's close ends its stream with its own `ended` (the Claude session does).
    const session = runner.lastSession;
    if (session === undefined) throw new Error('expected a session');
    // (The fake drops queued events once closed; a real stream drains them, so the close here
    // only queues the `ended`, as the real one's last event.)
    session.close = () => {
      session.pushEvent(sessionEvent.ended());
      return Promise.resolve();
    };
    await vi.advanceTimersByTimeAsync(IDLE);
    await until(() => transport.statuses.includes('paused'));
    await vi.advanceTimersByTimeAsync(10);
    expect(transport.statuses).toContain('paused');
    expect(transport.statuses).not.toContain('ended');
  });

  it('an outbound relayed event resets the idle timer', async () => {
    const { orchestrator, transport } = await openIdle(IDLE);

    // Activity at the last moment before the deadline resets the clock.
    await vi.advanceTimersByTimeAsync(IDLE - 1);
    runner.lastSession?.pushEvent(sessionEvent.delta('still working'));
    await until(() => transport.kinds.includes('agent.text.delta'));
    await vi.advanceTimersByTimeAsync(1);
    // Original deadline would have fired here had it not reset.
    expect(orchestrator.isParked(TICKET)).toBe(false);

    // A full window AFTER the reset still fires.
    await vi.advanceTimersByTimeAsync(IDLE);
    expect(orchestrator.isParked(TICKET)).toBe(true);
  });

  it('an inbound client message resets the idle timer', async () => {
    const { orchestrator, transport } = await openIdle(IDLE);

    await vi.advanceTimersByTimeAsync(IDLE - 1);
    void transport.deliver(TICKET, { kind: 'user_message', text: 'keep going' });
    await vi.advanceTimersByTimeAsync(1);
    expect(orchestrator.isParked(TICKET)).toBe(false);

    await vi.advanceTimersByTimeAsync(IDLE);
    expect(orchestrator.isParked(TICKET)).toBe(true);
  });

  it('idleTimeoutMs=0 disables the reclaim — it never fires', async () => {
    const { orchestrator, transport, bridge } = await openIdle(0);
    expect(orchestrator.idleTimerActive(TICKET)).toBe(false);

    await vi.advanceTimersByTimeAsync(900_000 * 10);
    expect(orchestrator.isParked(TICKET)).toBe(false);
    expect(runner.lastSession?.closed).toBe(false);
    expect(transport.statuses).not.toContain('paused');
    expect(bridge.isAttached(TICKET)).toBe(true);
  });

  it('inspect() reports the orchestrator idle clock', async () => {
    const { bridge } = await openIdle(IDLE);
    expect(bridge.inspect()).toEqual([
      { ticketId: TICKET, correlationId: CORR, relayedEvents: 2, idleTimerActive: true },
    ]);
  });
});

describe('AgentSessionBridge — flight recorder (B3)', () => {
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  let orchestrator: AgentSessionService;
  let transport: FakeTransport;
  let recorder: FakeFlightRecorder;
  let bridge: AgentSessionBridge;
  const logger: Logger = getLogger();

  beforeEach(() => {
    harness = buildTestApp();
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    orchestrator = new AgentSessionService(logger, 10, 0, createInteractiveHost());
    transport = new FakeTransport();
    recorder = new FakeFlightRecorder();
    bridge = new AgentSessionBridge(orchestrator, transport, () => logger, newLog(), recorder);
    seedTicket(harness);
  });
  afterEach(() => {
    resetAllPorts();
    resetAgentSessionRunner();
  });

  it('records breadcrumbs and flushes the buffer on a terminal error', async () => {
    runner.setScript([
      sessionEvent.started('sdk-1'),
      sessionEvent.toolStarted('t1', 'Bash'),
      sessionEvent.errored('sdk crashed'),
    ]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);

    const room = roomForTicket(TICKET);
    await until(() => transport.endedRooms.includes(room));

    // Breadcrumbs accumulated for THIS correlationId (relay.started + one per
    // relayed event — the fake injects 'thinking' after the scripted 'started'
    // and 'idle' before the terminal), and the error flushed exactly one dump.
    const live = recorder.get(CORR);
    expect(live[0]?.kind).toBe('relay.started');
    expect(live.filter((e) => e.kind === 'relay.event')).toHaveLength(5);
    expect(recorder.dumps).toHaveLength(1);
    expect(recorder.dumps[0]).toMatchObject({
      correlationId: CORR,
      reason: 'relay_terminal_error',
    });
  });

  it('does NOT flush on a clean end', async () => {
    runner.setScript([sessionEvent.started('sdk-1'), sessionEvent.ended()]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, CORR);

    const room = roomForTicket(TICKET);
    await until(() => transport.endedRooms.includes(room));
    expect(recorder.dumps).toHaveLength(0);
    expect(recorder.get(CORR).length).toBeGreaterThan(0);
  });
});

describe('AgentSessionBridge — catch-up from the log', () => {
  const logger: Logger = getLogger();

  it('catches a fresh mount up with the whole transcript, in order', async () => {
    const orchestrator = new ControllableOrchestrator();
    const transport = new FakeTransport();
    const bridge = new AgentSessionBridge(orchestrator, transport, () => logger, newLog());
    bridge.attach(TICKET, CORR);

    orchestrator.push(
      sessionEvent.started('sdk-1'),
      sessionEvent.text('one'),
      sessionEvent.toolStarted('t1', 'Edit'),
    );
    await until(() => transport.emitted.length === 3);

    const replayed = await transport.simulateJoin(TICKET);
    expect(replayed.map((e) => e.kind)).toEqual(['session.status', 'agent.text', 'tool.started']);
    expect(replayed.map((e) => e.seq)).toEqual([1, 2, 3]);
  });

  it('a reconnecting socket with a cursor gets ONLY what it missed', async () => {
    const orchestrator = new ControllableOrchestrator();
    const transport = new FakeTransport();
    const bridge = new AgentSessionBridge(orchestrator, transport, () => logger, newLog());
    bridge.attach(TICKET, CORR);

    orchestrator.push(sessionEvent.text('one'), sessionEvent.text('two'));
    await until(() => transport.emitted.length === 2);

    // It already has seq 1; the tail is everything after it.
    const missed = await transport.simulateJoin(TICKET, 1);
    expect(missed.map((e) => e.seq)).toEqual([2]);

    // A socket that is fully caught up gets nothing, not a duplicate.
    expect(await transport.simulateJoin(TICKET, 2)).toEqual([]);
  });

  it('keeps the transcript after terminal — a late join still gets the conversation', async () => {
    const orchestrator = new ControllableOrchestrator();
    const transport = new FakeTransport();
    const bridge = new AgentSessionBridge(orchestrator, transport, () => logger, newLog());
    bridge.attach(TICKET, CORR);
    const room = roomForTicket(TICKET);

    orchestrator.push(sessionEvent.text('the answer'), sessionEvent.ended());
    await until(() => transport.endedRooms.includes(room));

    // This is the whole point of the log: the old in-memory backlog was
    // cleared on detach, so an approved CR kept nothing of how it got there.
    const replayed = await transport.simulateJoin(TICKET);
    expect(replayed.map((e) => e.kind)).toEqual(['agent.text', 'session.status']);
    expect(bridge.isAttached(TICKET)).toBe(false);
  });

  it('never logs a transient event, so a late joiner does not see the text twice', async () => {
    const orchestrator = new ControllableOrchestrator();
    const transport = new FakeTransport();
    const bridge = new AgentSessionBridge(orchestrator, transport, () => logger, newLog());
    bridge.attach(TICKET, CORR);

    orchestrator.push(
      sessionEvent.delta('Hel'),
      sessionEvent.delta('lo'),
      sessionEvent.text('Hello'),
    );
    await until(() => transport.emitted.length === 3);

    // All three went out live; only the folded message is in the transcript.
    expect(transport.kinds).toEqual(['agent.text.delta', 'agent.text.delta', 'agent.text']);
    const replayed = await transport.simulateJoin(TICKET);
    expect(replayed.map((e) => e.kind)).toEqual(['agent.text']);
  });
});
