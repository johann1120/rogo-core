// Every socket message through the base conversation (_plans/mvp-rework/02-base-conversation.md,
// A3): the bridge hands each inbound message — for any key, attached or not — to
// `Conversations.deliver`/`answer` with the socket's principal as its sender. Driven end to end
// over the real bridge, host, ticket orchestrator and base, on the fake runner. Asserts:
//   - a `user_message` to a PARKED ticket re-opens it instead of being dropped; the re-open's first
//     prompt is the owner's text, not the seed, delivered exactly once, with the options the
//     ticket was first started with (resumed: the text alone; fresh: seed, extra instructions, text);
//   - a parked ticket's complete answers re-open it with the answers as the first prompt;
//   - `owner_answer` is echoed once; `by` is the socket's principal;
//   - text typed while a batch is open is held, and flushed once when the answers close it;
//   - a key whose prefix no purpose claims falls to `plain`: delivered live, never re-opened.

import type { Logger } from 'pino';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InteractiveTicketRow } from '../../../src/agent-execution/core/domain/interactive-ticket.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
  type SessionEvent,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { registerAgentSessionService } from '../../../src/agent-execution/core/ports/AgentSessionService.port.js';
import { getInteractiveTicketService } from '../../../src/agent-execution/core/ports/InteractiveTicketService.port.js';
import {
  type AgentSessionBacklogProvider,
  AgentSessionBridge,
  type AgentSessionClientMessage,
  type AgentSessionInboundHandler,
  type AgentSessionTransport,
  type InboundRefusal,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { AgentSessionService } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionService.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { createInteractiveHost } from '../../../src/agent-execution/infrastructure/agents/sessions/interactive-host.js';
import { getLogger } from '../../../src/logger.js';
import { registerSubjectResolvers } from '../../../src/platform/core/ports/SubjectCustomers.port.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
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

const ACTIVITY = 'solution_architect';
const AGENT_ID = '00000000-0000-4000-8000-0000000000ab';
const TICKET = 'ticket-inbound-1';
const SEED = 'Design the thing.';
const ADA = 'auth0|ada';

class Transport implements AgentSessionTransport {
  readonly emitted: SessionEvent[] = [];
  private inbound?: AgentSessionInboundHandler;

  emit(_room: string, event: SessionEvent): void {
    this.emitted.push(event);
  }
  setInboundHandler(handler: AgentSessionInboundHandler): void {
    this.inbound = handler;
  }
  endRoom(): void {
    // the room is not under test here
  }
  setBacklogProvider(_provider: AgentSessionBacklogProvider): void {
    // no socket joins here
  }
  send(key: string, message: AgentSessionClientMessage, by = ADA): Promise<InboundRefusal | null> {
    return this.inbound?.(key, message, { sub: by }) ?? Promise.resolve(null);
  }
}

function seedTicket(harness: TestHarness): void {
  registerSubjectResolvers({
    ticketId: (id) => Promise.resolve(id === TICKET ? { customerId: TEST_IDS.customerId } : null),
  });
  const now = new Date('2026-10-18T00:00:00.000Z');
  harness.store.agents.set(AGENT_ID, {
    id: AGENT_ID,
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
  harness.store.activityAgents.set('aa-inbound', {
    id: 'aa-inbound',
    activityType: ACTIVITY,
    agentId: AGENT_ID,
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
    promptSeed: SEED,
    priorComments: [],
    stepKey: 'step-1/cycle-1',
    assigneeUserId: null,
    correlationId: 'corr-inbound',
    createdAt: now,
    resolvedAt: null,
    resolvedByUserId: null,
  };
  harness.store.interactiveTickets.set(TICKET, ticket);
}

async function settle(predicate: () => boolean, ticks = 200): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('every socket message through the base conversation', () => {
  const logger: Logger = getLogger();
  let harness: TestHarness;
  let runner: FakeAgentSessionRunner;
  let orchestrator: AgentSessionService;
  let transport: Transport;
  let bridge: AgentSessionBridge;
  let log: FakeAgentSessionLog;

  beforeEach(() => {
    harness = buildTestApp();
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    const hosted = new HostedSessions(logger, 10, 0);
    orchestrator = new AgentSessionService(logger, 10, 0, createInteractiveHost(), hosted);
    registerAgentSessionService(orchestrator);
    transport = new Transport();
    log = new FakeAgentSessionLog(createInMemoryStore());
    bridge = new AgentSessionBridge(orchestrator, transport, () => logger, log);
    hosted.attachRelay(bridge);
    wireConversationBase({ host: hosted, log, room: bridge });
    seedTicket(harness);
  });

  afterEach(() => {
    resetAllPorts();
    resetAgentSessionRunner();
  });

  // Opens the ticket's session as the start route does, lets the relay record its anchor, parks it.
  async function startThenPark(): Promise<void> {
    runner.setScript([sessionEvent.started('prov-1')]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, 'corr-inbound');
    await settle(() => transport.emitted.some((e) => e.kind === 'session.status'));
    await settle(() => !bridge.isAttached(TICKET) || transport.emitted.length >= 2);
    await orchestrator.park(TICKET, 'idle');
    await settle(() => !orchestrator.hasSession(TICKET));
  }

  function kinds(): string[] {
    return transport.emitted.map((e) =>
      e.kind === 'session.status' ? `status:${e.status}` : e.kind,
    );
  }

  it('re-opens a parked ticket with the owner text alone, once, as it was first started', async () => {
    await getInteractiveTicketService().setStartOptions(TICKET, {
      permissionMode: 'bypassPermissions',
      extraInstructions: 'The operator submits the verdict.',
    });
    await startThenPark();

    expect(
      await transport.send(TICKET, { kind: 'user_message', text: 'Also cover refunds.' }),
    ).toBe(null);
    await settle(() => runner.opened.length === 2 && bridge.isAttached(TICKET));

    // Resumed: the transcript holds the seed, so the message is the whole first prompt.
    expect(runner.opened[1]).toMatchObject({
      resume: 'prov-1',
      initialPrompt: 'Also cover refunds.',
      permissionMode: 'bypassPermissions',
    });
    // Delivered exactly once: as the first prompt, never sent again into the new session.
    expect(runner.lastSession?.sentUserMessages).toEqual([]);
    expect(kinds()).toEqual(
      expect.arrayContaining(['owner.text', 'status:received', 'status:reopening']),
    );
    const echoed = transport.emitted.find((e) => e.kind === 'owner.text');
    expect(echoed).toMatchObject({ text: 'Also cover refunds.', by: ADA });
    // The re-open attached the relay to the room, as the start route does.
    expect(bridge.isAttached(TICKET)).toBe(true);
  });

  it('a fresh re-open (no anchor) sends the seed, the extra instructions, then the owner text', async () => {
    await getInteractiveTicketService().setStartOptions(TICKET, {
      extraInstructions: 'The operator submits the verdict.',
    });
    // Never started: no anchor, no session — the message opens a fresh one.
    expect(
      await transport.send(TICKET, { kind: 'user_message', text: 'Start with the API.' }),
    ).toBe(null);
    await settle(() => runner.opened.length === 1);
    expect(runner.opened[0]?.resume).toBeUndefined();
    expect(runner.opened[0]?.initialPrompt).toBe(
      `${SEED}\n\n---\n\nThe operator submits the verdict.\n\nStart with the API.`,
    );
    expect(runner.opened[0]?.permissionMode).toBe('default');
  });

  it("a parked ticket's complete answers re-open it with the answers, echoed once", async () => {
    await startThenPark();
    // The batch the session asked before it was parked, in the transcript.
    await bridge.recordOwnerEvent(
      TICKET,
      sessionEvent.questions('call-1', [{ id: 'Q1', question: 'Which store?' }]),
    );

    expect(
      await transport.send(TICKET, {
        kind: 'owner_answer',
        toolUseId: 'call-1',
        answers: [{ questionId: 'Q1', text: 'Postgres' }],
      }),
    ).toBe(null);
    await settle(() => runner.opened.length === 2);

    expect(runner.opened[1]?.initialPrompt).toBe(
      ['My answers to your questions:', '- Which store? Postgres'].join('\n'),
    );
    const answers = transport.emitted.filter((e) => e.kind === 'owner.answer');
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ questionBatchId: 'call-1', partial: false, by: ADA });
  });

  it('holds text typed while a batch is open, and flushes it once when the answers close it', async () => {
    runner.setScript([
      sessionEvent.started('prov-1'),
      sessionEvent.questions('call-1', [{ id: 'Q1' }, { id: 'Q2' }]),
    ]);
    await orchestrator.startForTicket(TICKET);
    bridge.attach(TICKET, 'corr-inbound');
    await settle(() => transport.emitted.some((e) => e.kind === 'agent.questions'));

    await transport.send(TICKET, { kind: 'user_message', text: 'And the refunds.' }, 'auth0|bob');
    expect(transport.emitted.at(-1)).toMatchObject({
      kind: 'owner.text',
      by: 'auth0|bob',
      held: { reason: 'questions', batchRefId: 'call-1' },
    });
    await transport.send(TICKET, {
      kind: 'owner_answer',
      toolUseId: 'call-1',
      answers: [{ questionId: 'Q1', text: 'one' }],
    });
    expect(runner.lastSession?.sentUserMessages).toEqual([]);
    await transport.send(TICKET, {
      kind: 'owner_answer',
      toolUseId: 'call-1',
      answers: [{ questionId: 'Q2', text: 'two' }],
    });
    expect(runner.lastSession?.sentUserMessages).toEqual(['And the refunds.']);
    expect(transport.emitted.filter((e) => e.kind === 'owner.text')).toHaveLength(1);
  });

  it('a key no purpose claims falls to plain: delivered live, never re-opened', async () => {
    const key = 'run-analysis:r-1';
    expect(await transport.send(key, { kind: 'user_message', text: 'Why?' })).toBe(null);
    await settle(() => transport.emitted.some((e) => e.kind === 'system.note'));
    expect(runner.opened).toEqual([]);
    expect(transport.emitted.map((e) => e.kind)).toEqual([
      'owner.text',
      'session.status',
      'system.note',
    ]);
    expect(transport.emitted.at(-1)).toMatchObject({
      text: 'This conversation re-opens from its own page.',
    });
  });

  it('a closed ticket refuses the message, for the sending socket only', async () => {
    const ticket = harness.store.interactiveTickets.get(TICKET);
    if (ticket === undefined) throw new Error('no ticket');
    harness.store.interactiveTickets.set(TICKET, { ...ticket, status: 'resolved' });
    expect(await transport.send(TICKET, { kind: 'user_message', text: 'Late.' })).toMatchObject({
      code: 'CLOSED',
    });
    expect(transport.emitted).toEqual([]);
  });
});
