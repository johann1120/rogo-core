// Conversations about runs (_plans/cr-retro/run-analysis-service.md, 7.2, 7.3) on the real session
// host and the fake session runner: two questions in one conversation are two analyses, each
// answered by the turn that answers it; a closed conversation fails its running question; a park
// mid-turn fails it; a restart fails what was left running; the session is read-only, relayed,
// and joinable only while open; through the real relay, a turn reaches the joined room.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import {
  accessOr,
  purposeJoinRule,
} from '../../../src/agent-execution/core/conversations/access.js';
import { ConversationToolsetsService } from '../../../src/agent-execution/core/conversations/toolsets.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
  type SessionEvent,
  type SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { getConversations } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import {
  registerConversationToolsets,
  resetConversationToolsets,
} from '../../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import {
  registerSessionJoinRule,
  resetSessionJoinRules,
} from '../../../src/agent-execution/core/ports/SessionJoinRule.port.js';
import {
  AgentSessionBridge,
  type AgentSessionTransport,
  roomForTicket,
} from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionBridge.js';
import { createTicketJoinAuthorizer } from '../../../src/agent-execution/infrastructure/agents/sessions/AgentSessionJoinAuthorizer.js';
import {
  HostedSessions,
  type SessionRelay,
} from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import { READ_ONLY_DISALLOWED_TOOLS } from '../../../src/change-requests/core/structured-contract/index.js';
import { EveryoneGrants } from '../../../src/organization/core/grants/EveryoneGrants.js';
import { registerGrants, resetGrants } from '../../../src/organization/core/ports/Grants.port.js';
import { resetToolsets } from '../../../src/platform/core/agent-toolsets/Toolsets.port.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/sessions.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { RunConversations } from '../../../src/run-insights/core/run-analysis/conversations/RunConversations.js';
import type { Asker } from '../../../src/run-insights/core/run-analysis/domain/asker.js';
import type { RecordRef } from '../../../src/run-insights/core/run-analysis/domain/scope.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryConversationStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryConversationStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { registerFakeToolsets } from '../../_helpers/fake-toolsets.js';
import {
  resetRunConversationsOnBase,
  runConversationsOnBase,
} from '../../_helpers/run-conversation-base.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { sessionEvent } from '../../_helpers/session-events.js';
import { withInMemorySessionLeases } from '../../_helpers/session-leases.js';

withInMemorySessionLeases();

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';

const recordRef = (recordId: string): RecordRef => ({
  recordId,
  changeRequestId: 'cr',
  customerId: CUSTOMER,
  repositoryId: null,
  kind: 'final',
  crStatus: 'completed',
  createdAt: new Date(0),
});
const logger = pino({ level: 'silent' });
// The base conversation's rows (03, 1.0): a conversation writes one at open and closes it.
let baseRows = new FakeConversationStore();
const person: Asker = { kind: 'person', sub: 'auth0|ada', customerId: CUSTOMER };

const checkouts: RunCheckouts = {
  prepare: (id) => Promise.resolve({ root: `/data/worktrees/run-analysis/${id}`, dirs: [] }),
  release: () => Promise.resolve(),
  lookOnlyCopy: () => {
    throw new Error('a hosted conversation takes no copy');
  },
  files: () => Promise.resolve(null),
  diff: () => Promise.resolve(''),
  sweep: () => Promise.resolve([]),
};

function conversationAgent(): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === CATALOG_AGENT_IDS.runConversation);
  if (seed === undefined) throw new Error('the conversation agent is not seeded');
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  const created = new Date('2026-01-01T00:00:00.000Z');
  return mapAgent({
    id: seed.id,
    description: seed.description,
    type: seed.type,
    family: seed.family,
    ...seedAgentFields(seed),
    modelEntryId: seed.modelEntryId,
    modelEntry: entry,
    configuration: seed.configuration,
    isActive: true,
    createdAt: created,
    updatedAt: created,
  });
}

// Drives the relay's side of the stream, as the socket bridge would: the turn hook rides on it.
function drain(host: HostedSessions, key: string): void {
  const events = host.events(key)[Symbol.asyncIterator]();
  void (async () => {
    while ((await events.next()).done !== true) {
      // consumed
    }
  })();
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

function turn(...events: SessionEventBody[]): SessionEventBody[] {
  return [...events, sessionEvent.status('idle')];
}

// A session's turn cap is read from the session settings when it opens (agent-run-caps-as-settings 2.4).
let settings: FakeSettings;
beforeEach(() => {
  settings = new FakeSettings();
  registerSettings(settings);
});
afterEach(() => {
  resetSettings();
});

describe('a conversation about runs', () => {
  let runner: FakeAgentSessionRunner;
  let host: HostedSessions;
  let analyses: InMemoryAnalysisStore;
  let conversations: RunConversations;
  let recordId: string;
  const attached: string[] = [];

  beforeEach(async () => {
    baseRows = new FakeConversationStore();
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    host = new HostedSessions(logger, 10, 0, new InMemoryHostedSessionStore());
    const relay: SessionRelay = {
      attach: (key) => {
        attached.push(key);
      },
      recordOwnerEvent: () => Promise.resolve(),
    };
    host.attachRelay(relay);
    const records = new InMemoryRunRecordStore();
    analyses = new InMemoryAnalysisStore();
    ({ recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    }));
    conversations = runConversationsOnBase(
      { host: host, rows: baseRows },
      (base) =>
        new RunConversations({
          base,
          conversations: new InMemoryConversationStore(),
          rows: () => baseRows,
          analyses,
          host: () => host,
          reads: () => ({
            reader: records,
            catalog: records,
            findings: analyses,
            analyses: analyses,
            checkouts,
            files: () => Promise.resolve(null),
          }),
          checkouts,
          agentFor: () => Promise.resolve(CATALOG_AGENT_IDS.runConversation),
          agentOf: () => Promise.resolve(conversationAgent()),
          readBudget: 100_000,
          logger,
        }),
    );
  });

  afterEach(() => {
    resetAgentSessionRunner();
    resetRunConversationsOnBase();
    attached.length = 0;
  });

  async function opened() {
    runner.setScript([sessionEvent.started('prov-1')]);
    const conversation = await conversations.open({ records: [recordRef(recordId)] }, person, {
      primer: 'Look at the developer step.',
    });
    drain(host, conversation.sessionKey);
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no session opened');
    return { conversation, session };
  }

  it('opens a read-only hosted session on the conversation agent, relayed', async () => {
    const { conversation } = await opened();
    expect(runner.opened[0]).toMatchObject({
      model: 'claude-opus-5-5',
      authMode: 'subscription',
      tools: ['Read', 'Grep', 'Glob'],
      sessionTools: { serverName: 'run_record' },
    });
    expect(runner.opened[0]?.initialPrompt).toContain('Look at the developer step.');
    expect(runner.opened[0]?.disallowedTools).toEqual(
      expect.arrayContaining(['Bash', 'Write', 'Edit']),
    );
    expect(attached).toEqual([conversation.sessionKey]);
    expect(await conversations.joinAllowed(conversation.id)).toBe(true);
  });

  // 03, 1.0: the base conversation's row, written with the conversation and closed with it.
  it('writes the base conversation row at open and closes it with the conversation', async () => {
    const { conversation } = await opened();
    expect(await baseRows.get(conversation.id)).toMatchObject({
      id: conversation.id,
      purpose: 'run_conversation',
      type: 'run_record',
      ref: { recordIds: [recordId], changeRequestId: conversation.changeRequestId },
      customerId: CUSTOMER,
      openedBy: 'auth0|ada',
      activityType: 'run_conversation',
      agentId: CATALOG_AGENT_IDS.runConversation,
      sessionKey: conversation.sessionKey,
      state: 'open',
    });
    await conversations.close(conversation.id);
    expect(await baseRows.get(conversation.id)).toMatchObject({
      state: 'closed',
      closedAt: expect.any(Date),
    });
  });

  it('a question asked while the opening turn runs waits for it, then gets its own turn (03 by-hand)', async () => {
    const { conversation, session } = await opened();
    const asked = await conversations.tell(conversation.id, 'Which step took longest?', person);
    // The opening turn is still running: the question is not sent into it.
    expect(session.sentUserMessages).toEqual([]);
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();
    expect(session.sentUserMessages).toEqual(['Which step took longest?']);
    expect((await analyses.get(asked.id))?.state).toBe('running');
    for (const e of turn(sessionEvent.text('solution_architect, at 329 s.'))) session.pushEvent(e);
    await settle();
    expect(await analyses.get(asked.id)).toMatchObject({
      state: 'answered',
      answerText: 'solution_architect, at 329 s.',
    });
  });

  it('answers two questions as two analyses, each by the turn that answers it', async () => {
    const { conversation, session } = await opened();
    // The opening turn answers no question.
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();

    const first = await conversations.tell(conversation.id, 'Why did the developer fail?', person);
    const second = await conversations.tell(conversation.id, 'And what came next?', person);
    // The second waits for the first's turn to end (03 by-hand run: a message sent mid-turn is
    // taken into that turn, and every answer after lands one off).
    expect(session.sentUserMessages).toEqual(['Why did the developer fail?']);
    for (const e of turn(sessionEvent.text('It hit max turns.'), {
      kind: 'usage.tick',
      actor: 'system',
      scope: 'turn',
      inputTokens: 300,
      outputTokens: 40,
      costUsd: 0.12,
    })) {
      session.pushEvent(e);
    }
    await settle();
    expect(await analyses.get(first.id)).toMatchObject({
      state: 'answered',
      answerText: 'It hit max turns.',
      tokensInput: 300,
      tokensOutput: 40,
      costUsd: 0.12,
      conversationId: conversation.id,
      kind: 'run_conversation',
    });
    expect((await analyses.get(second.id))?.state).toBe('running');
    // The first's turn ended: now the second goes out.
    expect(session.sentUserMessages).toEqual([
      'Why did the developer fail?',
      'And what came next?',
    ]);

    for (const e of turn(sessionEvent.text('The review sent it back.'))) session.pushEvent(e);
    await settle();
    expect(await analyses.get(second.id)).toMatchObject({
      state: 'answered',
      answerText: 'The review sent it back.',
    });
  });

  // 12 A0 — today's rule for a second person (`_plans/mvp-rework/12-authorize-by-permissions.md`):
  // any person of the customer joins the room of a conversation another opened, while it is open,
  // and asks in it; the base lets their message through. Stays green through 12's A and B.
  it('a second person joins and asks in a conversation another opened (12 A0)', async () => {
    registerSessionJoinRule(
      'run-analysis',
      purposeJoinRule(
        'run-analysis',
        (id) => conversations.joinAllowed(id),
        'the conversation is closed',
      ),
    );
    const authorize = createTicketJoinAuthorizer();
    const { conversation, session } = await opened();
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();

    const bob: Asker = { kind: 'person', sub: 'auth0|bob', customerId: CUSTOMER };
    expect(
      await authorize({
        ticketId: conversation.sessionKey,
        user: { sub: 'auth0|bob' },
        moment: 'join',
      }),
    ).toEqual({ ok: true });
    const asked = await conversations.tell(conversation.id, 'Who reviewed it?', bob);
    expect(session.sentUserMessages).toEqual(['Who reviewed it?']);
    const view = await getConversations().find(conversation.id);
    expect(view?.openedBy).toBe('auth0|ada');
    expect((await analyses.get(asked.id))?.asker).toEqual(bob);

    await conversations.close(conversation.id);
    expect(
      await authorize({
        ticketId: conversation.sessionKey,
        user: { sub: 'auth0|bob' },
        moment: 'join',
      }),
    ).toEqual({ ok: false, reason: 'the conversation is closed' });
    resetSessionJoinRules();
  });

  it('fails a running question when the conversation is closed, and refuses another', async () => {
    const { conversation, session } = await opened();
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();
    const asked = await conversations.tell(conversation.id, 'Still there?', person);
    expect(await conversations.close(conversation.id)).toBe(true);
    expect(await analyses.get(asked.id)).toMatchObject({
      state: 'failed',
      error: 'the conversation was closed',
    });
    await expect(conversations.tell(conversation.id, 'Again?', person)).rejects.toThrow(/closed/);
    expect(await conversations.joinAllowed(conversation.id)).toBe(false);
  });

  it("fails a question parked mid-turn or left running by a restart, and refuses another customer's asker", async () => {
    const { conversation, session } = await opened();
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();
    const parked = await conversations.tell(conversation.id, 'One', person);
    await conversations.parked(conversation.sessionKey, 'relay_failed');
    expect(await analyses.get(parked.id)).toMatchObject({
      state: 'failed',
      error: 'the session stopped: relay_failed',
    });

    const left = await conversations.tell(conversation.id, 'Two', person);
    expect(await conversations.recover()).toBe(1);
    expect(await analyses.get(left.id)).toMatchObject({
      state: 'failed',
      error: 'interrupted: the api restarted',
    });

    await expect(
      conversations.tell(conversation.id, 'Three', {
        kind: 'person',
        sub: 'x',
        customerId: '00000000-0000-4000-8000-0000000000a9',
      }),
    ).rejects.toThrow(/another customer/);
  });
});

function unsubscribed(): void {
  // nothing subscribed
}

// The room a joined socket listens on, as the Socket.IO transport keeps it.
class RoomTransport implements AgentSessionTransport {
  readonly emitted: { room: string; event: SessionEvent }[] = [];

  emit(room: string, event: SessionEvent): void {
    this.emitted.push({ room, event });
  }

  setInboundHandler(): void {
    // nothing is sent from a socket here
  }

  endRoom(): void {
    // the room outlives this test
  }

  setBacklogProvider(): void {
    // a join here takes no backlog
  }
}

describe('a conversation through the session relay', () => {
  afterEach(() => {
    resetAgentSessionRunner();
    resetSessionJoinRules();
    resetRunConversationsOnBase();
  });

  it("streams a turn to the conversation's room, joinable while the conversation is open", async () => {
    const runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    const host = new HostedSessions(logger, 10, 0, new InMemoryHostedSessionStore());
    const transport = new RoomTransport();
    const bridge = new AgentSessionBridge(
      host,
      transport,
      () => logger,
      new FakeAgentSessionLog(createInMemoryStore()),
    );
    host.attachRelay(bridge);
    const records = new InMemoryRunRecordStore();
    const analyses = new InMemoryAnalysisStore();
    const { recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    const conversations = runConversationsOnBase(
      { host: host, rows: baseRows },
      (base) =>
        new RunConversations({
          base,
          conversations: new InMemoryConversationStore(),
          rows: () => baseRows,
          analyses,
          host: () => host,
          reads: () => ({
            reader: records,
            catalog: records,
            findings: analyses,
            analyses: analyses,
            checkouts,
            files: () => Promise.resolve(null),
          }),
          checkouts,
          agentFor: () => Promise.resolve(CATALOG_AGENT_IDS.runConversation),
          agentOf: () => Promise.resolve(conversationAgent()),
          readBudget: 100_000,
          logger,
        }),
    );
    // As the api registers it (wiring.ts).
    registerSessionJoinRule(
      'run-analysis',
      purposeJoinRule(
        'run-analysis',
        (id) => conversations.joinAllowed(id),
        'the conversation is closed',
      ),
    );
    const authorize = createTicketJoinAuthorizer();

    runner.setScript([sessionEvent.started('prov-1')]);
    const conversation = await conversations.open({ records: [recordRef(recordId)] }, person);
    expect(
      await authorize({
        ticketId: conversation.sessionKey,
        user: { sub: 'auth0|ada' },
        moment: 'join',
      }),
    ).toEqual({ ok: true });
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no session opened');
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();

    const asked = await conversations.tell(conversation.id, 'Why did the developer fail?', person);
    for (const e of turn(sessionEvent.text('It hit max turns.'))) session.pushEvent(e);
    await settle();

    const room = roomForTicket(conversation.sessionKey);
    const texts = transport.emitted
      .filter((e) => e.room === room && e.event.kind === 'agent.text')
      .map((e) => (e.event.kind === 'agent.text' ? e.event.text : ''));
    expect(texts).toEqual(['Ready.', 'It hit max turns.']);
    expect(await analyses.get(asked.id)).toMatchObject({
      state: 'answered',
      answerText: 'It hit max turns.',
    });

    await conversations.close(conversation.id);
    expect(
      await authorize({
        ticketId: conversation.sessionKey,
        user: { sub: 'auth0|ada' },
        moment: 'join',
      }),
    ).toEqual({
      ok: false,
      reason: 'the conversation is closed',
    });
  });
});

// The target-chat baseline (_plans/target-chat-and-attachments.md, Phase 0). Target chat opens
// its sessions the way `RunConversations.openSession` does and reopens a parked one on the next
// message (Phase 3.1, 3.5), without changing this service: these pin what a conversation about
// runs does today — the open the host is handed, the agent asked for, the refusals, a park and
// the reopen after it — so a later phase that moves any of it fails here.
describe('a conversation about runs, as target chat finds it', () => {
  const REPOSITORY = '00000000-0000-4000-8000-0000000000b1';
  const AGENT_ID = '00000000-0000-4000-8000-0000000000c1';
  const created = new Date('2026-01-01T00:00:00.000Z');

  // A fixed hosted agent, so the open is pinned against this service and not the seed.
  function hostedAgent(over: Partial<Agent> = {}): Agent {
    return {
      id: AGENT_ID,
      name: 'run-conversation-fixture',
      description: null,
      type: 'model',
      family: 'anthropic',
      harness: 'claude_code',
      model: 'claude-sonnet-5-5',
      mode: 'auto_session',
      effort: 'medium',
      maxBudgetUsd: 5,
      taskBudgetTokens: null,
      permissionMode: null,
      authMode: 'subscription',
      contextWindow: null,
      configuration: {},
      isActive: true,
      createdAt: created,
      updatedAt: created,
      ...over,
    };
  }

  let runner: FakeAgentSessionRunner;
  let host: HostedSessions;
  let analyses: InMemoryAnalysisStore;
  let store: InMemoryConversationStore;
  let records: InMemoryRunRecordStore;
  let recordId: string;
  let agentAsked: (string | null)[];
  let prepared: { id: string; plans: number }[];
  // Ids in order across every service a case builds, so two never share one.
  let n: number;

  function build(
    over: {
      agentFor?: (repositoryId: string | null) => Promise<string | null>;
      agentOf?: (agentId: string) => Promise<Agent | null>;
      dirs?: { name: string; problem: string | null }[];
    } = {},
  ): RunConversations {
    const own: RunCheckouts = {
      ...checkouts,
      prepare: (id, plans) => {
        prepared.push({ id, plans: plans.length });
        return Promise.resolve({
          root: `/data/worktrees/run-analysis/${id}`,
          dirs: (over.dirs ?? []).map((d) => ({
            repositoryId: REPOSITORY,
            name: d.name,
            path: `/data/worktrees/run-analysis/${id}/${d.name}`,
            head: null,
            problem: d.problem,
          })),
        });
      },
    };
    const conversations = runConversationsOnBase(
      { host: host, rows: baseRows },
      (base) =>
        new RunConversations({
          base,
          conversations: store,
          rows: () => baseRows,
          analyses,
          host: () => host,
          reads: () => ({
            reader: records,
            catalog: records,
            findings: analyses,
            analyses: analyses,
            checkouts: own,
            files: () => Promise.resolve(null),
          }),
          checkouts: own,
          agentFor:
            over.agentFor ??
            ((repositoryId) => {
              agentAsked.push(repositoryId);
              return Promise.resolve(AGENT_ID);
            }),
          agentOf: over.agentOf ?? (() => Promise.resolve(hostedAgent())),
          readBudget: 100_000,
          logger,
          newId: () => {
            n += 1;
            return `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
          },
        }),
    );
    // As the api registers it (wiring.ts).
    host.onParked('run-analysis', (key, why) => conversations.parked(key, why));
    return conversations;
  }

  beforeEach(async () => {
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    host = new HostedSessions(logger, 10, 0, new InMemoryHostedSessionStore());
    host.attachRelay({ attach: unsubscribed, recordOwnerEvent: () => Promise.resolve() });
    analyses = new InMemoryAnalysisStore();
    store = new InMemoryConversationStore();
    baseRows = new FakeConversationStore();
    records = new InMemoryRunRecordStore();
    agentAsked = [];
    prepared = [];
    n = 0;
    ({ recordId } = await writeFixtureRecord(records, {
      customerId: CUSTOMER,
      repositoryId: REPOSITORY,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    }));
  });

  afterEach(() => {
    resetAgentSessionRunner();
    resetRunConversationsOnBase();
  });

  async function openedOn(conversations: RunConversations, asker: Asker = person) {
    runner.setScript([sessionEvent.started('prov-1')]);
    const conversation = await conversations.open({ records: [recordRef(recordId)] }, asker);
    drain(host, conversation.sessionKey);
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no session opened');
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();
    return { conversation, session };
  }

  it('hands the host this open: key, owner, agent, caps, and a read-only session', async () => {
    const conversations = build({ dirs: [{ name: 'target', problem: null }] });
    const open = vi.spyOn(host, 'open');
    const { conversation } = await openedOn(conversations);
    const id = '00000000-0000-4000-8000-000000000001';
    expect(conversation).toMatchObject({
      id,
      sessionKey: `run-analysis:${id}`,
      agentId: AGENT_ID,
      customerId: CUSTOMER,
      primer: null,
      state: 'open',
      recordIds: [recordId],
    });
    expect(prepared).toEqual([{ id, plans: 1 }]);
    const input = open.mock.calls[0]?.[0];
    if (input === undefined) throw new Error('the host was not opened');
    const { params, onTurnEnd, ...rest } = input;
    expect(typeof onTurnEnd).toBe('function');
    expect(rest).toEqual({
      key: `run-analysis:${id}`,
      owner: { kind: 'feature', feature: 'run-analysis', id, customerId: CUSTOMER },
      harness: 'claude_code',
      maxBudgetUsd: 5,
      agentId: AGENT_ID,
    });
    const { sessionTools, ...plain } = params;
    expect(sessionTools?.serverName).toBe('run_record');
    expect(sessionTools?.tools.map((t) => t.name)).toEqual([
      'run_overview',
      'run_timeline',
      'run_attempt',
      'run_transcript',
      'run_search',
      'run_diff',
      'run_events',
      'run_findings',
      'runs_find',
      'runs_step_history',
      'run_costs_by',
      'run_rework',
      'run_parts',
    ]);
    expect(plain).toEqual({
      cwd: `/data/worktrees/run-analysis/${id}`,
      initialPrompt: 'Read run_overview, then wait: the person asks the questions.',
      model: 'claude-sonnet-5-5',
      authMode: 'subscription',
      permissionMode: 'default',
      correlationId: `run-analysis:${id}`,
      systemPromptAppend: [
        "You are Rogo's run analyst, in a conversation with a person about one or more CR runs.",
        'You read their run records through the run_record tools and the code with Read, Grep and Glob; you change nothing.',
        "`target/` is the target repository at the run's last head, read-only.",
        'Answer each question from the record and the code, citing where each claim is (a part, an attempt, a session line, a path at a commit). Say what the record does not hold.',
      ].join('\n'),
      tools: ['Read', 'Grep', 'Glob'],
      allowedTools: [
        'mcp__run_record__run_overview',
        'mcp__run_record__run_timeline',
        'mcp__run_record__run_attempt',
        'mcp__run_record__run_transcript',
        'mcp__run_record__run_search',
        'mcp__run_record__run_diff',
        'mcp__run_record__run_events',
        'mcp__run_record__run_findings',
        'mcp__run_record__runs_find',
        'mcp__run_record__runs_step_history',
        'mcp__run_record__run_costs_by',
        'mcp__run_record__run_rework',
        'mcp__run_record__run_parts',
        'Read',
        'Grep',
        'Glob',
      ],
      disallowedTools: READ_ONLY_DISALLOWED_TOOLS,
      settingSources: [],
      // `sessions.maxTurns`' default: the agent row carries no cap.
      maxTurns: 1000,
      effort: 'medium',
    });
  });

  // 11 R5.3: the retro's (and every run conversation's) open mounts its purpose's toolsets for the
  // asker; the params above, with no mount registered, are today's.
  it('mounts the run conversation’s Rogo toolsets for the asker, beside its own tools', async () => {
    registerFakeToolsets();
    registerGrants(new EveryoneGrants());
    registerConversationToolsets(
      new ConversationToolsetsService({
        access: accessOr(getConversations),
        log: () => new FakeAgentSessionLog(createInMemoryStore()),
      }),
    );
    try {
      const conversations = build({ dirs: [{ name: 'target', problem: null }] });
      await openedOn(conversations);
      const params = runner.opened[0];
      expect(params?.sessionTools?.serverName).toBe('run_record');
      expect(params?.toolsets?.map((server) => server.serverName)).toEqual(['rogo-cr', 'rogo-ops']);
      expect(params?.allowedTools).toEqual(
        expect.arrayContaining([
          'mcp__run_record__run_overview',
          'mcp__rogo-cr__explain_cr',
          'mcp__rogo-cr__cr_audit',
          'mcp__rogo-cr__cr_timing',
          'mcp__rogo-ops__system_status',
        ]),
      );
      // Not a run conversation's: the step-in's redo preview.
      expect(params?.allowedTools).not.toContain('mcp__rogo-cr__redo_preview');
      expect(params?.systemPromptAppend).toContain('Rogo tools you may call');
    } finally {
      resetConversationToolsets();
      resetToolsets();
      resetGrants();
    }
  });

  it('caps the session at sessions.maxTurns, leaves effort out when the agent sets none, and says when there is no code', async () => {
    const conversations = build({
      agentOf: () => Promise.resolve(hostedAgent({ effort: null })),
    });
    await openedOn(conversations);
    const params = runner.opened[0];
    expect(params?.maxTurns).toBe(1000);
    expect(params).not.toHaveProperty('effort');
    expect(params?.systemPromptAppend).toContain(
      'There is no checkout of the code; read the record only.',
    );
  });

  it('reads sessions.maxTurns at the first record’s repository, over the customer’s', async () => {
    await settings.override(SESSION_MAX_TURNS, 9, { level: 'customer', id: CUSTOMER });
    await settings.override(SESSION_MAX_TURNS, 7, { level: 'repository', id: REPOSITORY });
    await openedOn(build());
    expect(runner.opened[0]?.maxTurns).toBe(7);
  });

  it('a repository that is gone reads the setting at global, and the session still opens', async () => {
    await settings.override(SESSION_MAX_TURNS, 7, { level: 'repository', id: REPOSITORY });
    await settings.override(SESSION_MAX_TURNS, 5);
    settings.removeScope({ level: 'repository', id: REPOSITORY });
    await openedOn(build());
    expect(runner.opened[0]?.maxTurns).toBe(5);
  });

  it('caps a dsh session at sessions.maxToolCalls, in tool calls', async () => {
    await settings.override(SESSION_MAX_TURNS, 7, { level: 'repository', id: REPOSITORY });
    await settings.override(SESSION_MAX_TOOL_CALLS, 21, { level: 'repository', id: REPOSITORY });
    const conversations = build({
      agentOf: () =>
        Promise.resolve(
          hostedAgent({ harness: 'dsh', model: 'qwen3-coder', family: 'qwen', authMode: 'none' }),
        ),
    });
    await openedOn(conversations);
    expect(runner.opened[0]?.maxTurns).toBe(21);
  });

  it('names a checkout that could not be made, and puts the primer before the intro', async () => {
    const conversations = build({ dirs: [{ name: 'target', problem: 'bundle refused' }] });
    runner.setScript([sessionEvent.started('prov-1')]);
    await conversations.open({ records: [recordRef(recordId)] }, person, {
      primer: 'Look at the developer step.',
    });
    expect(runner.opened[0]?.initialPrompt).toBe(
      'Look at the developer step.\n\nRead run_overview, then wait: the person asks the questions.',
    );
    expect(runner.opened[0]?.systemPromptAppend).toContain(
      '`target/` could not be checked out (bundle refused); use run_diff for its commits.',
    );
  });

  it("asks for the agent of the first record's repository; an operator's conversation takes the record's customer", async () => {
    const conversations = build();
    const { conversation } = await openedOn(conversations, { kind: 'operator', sub: 'auth0|op' });
    expect(agentAsked).toEqual([REPOSITORY]);
    expect(conversation.customerId).toBe(CUSTOMER);
    const other = await openedOn(conversations, {
      kind: 'person',
      sub: 'auth0|ada',
      customerId: '00000000-0000-4000-8000-0000000000a9',
    });
    expect(other.conversation.customerId).toBe('00000000-0000-4000-8000-0000000000a9');
  });

  it('refuses NO_AGENT before any row when nothing is assigned, and after the row for an agent it cannot open', async () => {
    const none = build({ agentFor: () => Promise.resolve(null) });
    await expect(none.open({ records: [recordRef(recordId)] }, person)).rejects.toMatchObject({
      name: 'ConversationRefusedError',
      code: 'NO_AGENT',
      message: 'no agent is assigned to run_conversation',
    });
    expect(store.conversations.size).toBe(0);

    const gone = build({ agentOf: () => Promise.resolve(null) });
    await expect(gone.open({ records: [recordRef(recordId)] }, person)).rejects.toMatchObject({
      code: 'NO_AGENT',
      message: `agent ${AGENT_ID} not found`,
    });
    const human = build({
      agentOf: () =>
        Promise.resolve(
          hostedAgent({ name: 'human', type: 'human', harness: 'none', model: null, mode: null }),
        ),
    });
    await expect(human.open({ records: [recordRef(recordId)] }, person)).rejects.toMatchObject({
      code: 'NO_AGENT',
      message: 'agent human cannot hold a hosted session',
    });
    // Both rows were written before the session failed to open, and stay open.
    expect([...store.conversations.values()].map((c) => c.state)).toEqual(['open', 'open']);
    expect(runner.opened).toHaveLength(0);
  });

  it('refuses NOT_FOUND for a conversation that does not exist', async () => {
    const conversations = build();
    await expect(
      conversations.tell('00000000-0000-4000-8000-0000000000ff', 'Hello?', person),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('fails the question whose turn ends in an error', async () => {
    const conversations = build();
    const { conversation, session } = await openedOn(conversations);
    const asked = await conversations.tell(conversation.id, 'Why?', person);
    session.pushEvent(sessionEvent.text('Partly'));
    session.pushEvent(sessionEvent.errored('provider 500'));
    await settle();
    expect(await analyses.get(asked.id)).toMatchObject({
      state: 'failed',
      error: 'the turn ended in an error',
    });
  });

  it('a park mid-turn fails the question; the next one reopens the session with it as the first prompt, and that turn answers it', async () => {
    const conversations = build();
    const { conversation, session } = await openedOn(conversations);
    const lost = await conversations.tell(conversation.id, 'One', person);
    await host.park(conversation.sessionKey, 'relay_failed');
    expect(await analyses.get(lost.id)).toMatchObject({
      state: 'failed',
      error: 'the session stopped: relay_failed',
    });
    expect(session.sentUserMessages).toEqual(['One']);

    runner.setScript([sessionEvent.started('prov-2')]);
    const next = await conversations.tell(conversation.id, 'Two', person);
    // The base re-opens it in the background (03 4.2: the question goes through `deliver`).
    await vi.waitFor(() => {
      expect(runner.opened).toHaveLength(2);
    });
    const [first, again] = runner.opened;
    // The same session again, only its first prompt is the question. The lease and the anchor
    // hook are each open's own (01-session-resume), and so is the sender hook (12 A3).
    const perOpen = {
      sessionTools: undefined,
      resume: undefined,
      leash: undefined,
      onSessionStarted: undefined,
      onMessageConsumed: undefined,
    };
    expect({ ...again, ...perOpen }).toEqual({
      ...first,
      ...perOpen,
      initialPrompt: 'Two',
    });
    const reopened = runner.lastSession;
    if (reopened === undefined || reopened === session) throw new Error('not reopened');
    expect(reopened.sentUserMessages).toEqual([]);
    drain(host, conversation.sessionKey);
    for (const e of turn(sessionEvent.text('Two it is.'))) reopened.pushEvent(e);
    await settle();
    expect(await analyses.get(next.id)).toMatchObject({
      state: 'answered',
      answerText: 'Two it is.',
    });
    expect(await conversations.joinAllowed(conversation.id)).toBe(true);
  });

  // 03 4.2: two questions asked during one re-open both keep their analyses — the re-open's turn
  // map is what was asked since the park — and the transcript says whose each turn is.
  it('two questions during one re-open: both answered, each by its own turn; the owners are said', async () => {
    const said: (string | null)[] = [];
    host.attachRelay({
      attach: unsubscribed,
      recordOwnerEvent: (_key, body) => {
        if (body.kind === 'purpose.event' && body.name === 'turn.owner') {
          said.push((body.payload as { analysisId: string | null }).analysisId);
        }
        return Promise.resolve();
      },
    });
    const conversations = build();
    const { conversation } = await openedOn(conversations);
    await host.park(conversation.sessionKey, 'idle');

    runner.setScript([sessionEvent.started('prov-2')]);
    const one = await conversations.tell(conversation.id, 'One', person);
    const two = await conversations.tell(conversation.id, 'Two', person);
    await vi.waitFor(() => {
      expect(runner.opened).toHaveLength(2);
    });
    const reopened = runner.lastSession;
    if (reopened === undefined) throw new Error('not reopened');
    expect(runner.opened[1]?.initialPrompt).toBe('One');
    // The second waits for the first's turn to end (03 by-hand run), then goes out.
    drain(host, conversation.sessionKey);
    expect(reopened.sentUserMessages).toEqual([]);
    for (const e of turn(sessionEvent.text('One it is.'))) reopened.pushEvent(e);
    await settle();
    await vi.waitFor(() => {
      expect(reopened.sentUserMessages).toEqual(['Two']);
    });
    for (const e of turn(sessionEvent.text('Two it is.'))) reopened.pushEvent(e);
    await settle();
    expect(await analyses.get(one.id)).toMatchObject({
      state: 'answered',
      answerText: 'One it is.',
    });
    expect(await analyses.get(two.id)).toMatchObject({
      state: 'answered',
      answerText: 'Two it is.',
    });
    // The opening turn's (none), the first question's as it was asked and as the re-open began,
    // then the second's once the first's turn ended.
    expect(said).toEqual([null, one.id, one.id, two.id]);
  });

  // 03 1.0 / 4.2: a conversation from before the switch has its row as the backfill migration
  // writes it (no agent kept on it): the base reads it, its room is joinable, and a question
  // re-opens its parked session through the base.
  it('a pre-switch conversation, its row as the backfill writes it, is read, joined and re-opened', async () => {
    const conversations = build();
    const { conversation } = await openedOn(conversations);
    const at = new Date('2026-10-01T00:00:00.000Z');
    baseRows.rows.set(conversation.id, {
      id: conversation.id,
      purpose: 'run_conversation',
      type: 'run_record',
      ref: { recordIds: conversation.recordIds, changeRequestId: conversation.changeRequestId },
      customerId: conversation.customerId,
      openedBy: 'auth0|ada',
      activityType: 'run_conversation',
      agentId: null,
      sessionKey: conversation.sessionKey,
      state: 'open',
      createdAt: at,
      lastActivityAt: at,
      closedAt: null,
    });
    expect(await getConversations().find(conversation.id)).toMatchObject({
      id: conversation.id,
      purpose: 'run_conversation',
      type: 'run_record',
      state: 'open',
      sessionKey: conversation.sessionKey,
    });
    expect(await conversations.joinAllowed(conversation.id)).toBe(true);

    await host.park(conversation.sessionKey, 'idle');
    runner.setScript([sessionEvent.started('prov-2')]);
    await conversations.tell(conversation.id, 'Still there?', person);
    await vi.waitFor(() => {
      expect(runner.opened.map((p) => p.initialPrompt).at(-1)).toBe('Still there?');
    });
  });

  // 03 4.2: a question reaches the session only through `tell`, which records its analysis: a
  // message to the conversation without one is refused before anything is written.
  it('a message with no analysis is refused, and nothing is echoed or sent', async () => {
    const conversations = build();
    const { conversation, session } = await openedOn(conversations);
    await expect(
      getConversations().deliver(conversation.sessionKey, {
        text: 'Hello?',
        by: 'auth0|ada',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_CONTEXT' });
    expect(session.sentUserMessages).toEqual([]);
  });

  it('an idle park fails nothing; the next question reopens the session, and the one left running stays running', async () => {
    const conversations = build();
    const { conversation } = await openedOn(conversations);
    const left = await conversations.tell(conversation.id, 'One', person);
    await host.park(conversation.sessionKey, 'idle');
    expect((await analyses.get(left.id))?.state).toBe('running');

    runner.setScript([sessionEvent.started('prov-2')]);
    const next = await conversations.tell(conversation.id, 'Two', person);
    await vi.waitFor(() => {
      expect(runner.opened).toHaveLength(2);
    });
    expect(runner.opened.map((p) => p.initialPrompt)).toEqual([
      'Read run_overview, then wait: the person asks the questions.',
      'Two',
    ]);
    const reopened = runner.lastSession;
    drain(host, conversation.sessionKey);
    for (const e of turn(sessionEvent.text('Two it is.'))) reopened?.pushEvent(e);
    await settle();
    expect((await analyses.get(next.id))?.state).toBe('answered');
    expect((await analyses.get(left.id))?.state).toBe('running');
    // Only a restart's recover (or a close) ends it.
    expect(await conversations.recover()).toBe(1);
    expect((await analyses.get(left.id))?.state).toBe('failed');
  });
});
