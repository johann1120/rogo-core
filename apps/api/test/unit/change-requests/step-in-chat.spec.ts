// 04-join-any-session, "The chat (steer)": the chat on a stopped run, on 02's purpose interface.
//
//   - the composer is on while any registered hold is open (a stopped steer, 05's ask), off when
//     none is
//   - the chat opens on the person's first message, on the run's own key, resuming the anchor the
//     worker's stopped drive left — read-only tools only — and a worker drive, the chat, an idle
//     park, a re-open and the carried-on worker drive are one anchor on one lease epoch chain
//   - `closeDriver` is idempotent with no live session, refused `CHAT_MID_TURN` while a turn is in
//     flight
//   - a harness whose look-only runs are `checked` offers no steer chat until step 8's spike

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { ConversationAccessService } from '../../../src/agent-execution/core/conversations/access.js';
import { ConversationToolsetsService } from '../../../src/agent-execution/core/conversations/toolsets.js';
import type { AgentContext } from '../../../src/agent-execution/core/domain/agent.js';
import { agentConfigForAssignment } from '../../../src/agent-execution/core/domain/mapAgentToConfig.js';
import {
  type SessionSeat,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import type { SessionLeaseTimings } from '../../../src/agent-execution/core/domain/session-lease.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { getConversationAccess } from '../../../src/agent-execution/core/ports/ConversationAccess.port.js';
import {
  registerConversationPurpose,
  resetConversationPurposes,
} from '../../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { ConversationRefusedError } from '../../../src/agent-execution/core/ports/Conversations.port.js';
import { registerConversationToolsets } from '../../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import {
  registerHostedSessionStore,
  resetHostedSessionStore,
} from '../../../src/agent-execution/core/ports/HostedSessionStore.port.js';
import { registerSessionLeaseStore } from '../../../src/agent-execution/core/ports/SessionLease.port.js';
import { ClaudeCodeHeadlessAgent } from '../../../src/agent-execution/infrastructure/agents/model-agent.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import {
  registerChatHold,
  resetChatHolds,
} from '../../../src/change-requests/core/ports/ChatHolds.port.js';
import { STEP_IN_TOOLSETS } from '../../../src/change-requests/core/step-in/chat-common.js';
import {
  HEADLESS_RUN_PURPOSE,
  headlessRunConversationId,
} from '../../../src/change-requests/core/step-in/headless-run.js';
import { StepInChat } from '../../../src/change-requests/core/step-in/StepInChat.js';
import {
  carryOnContinuation,
  continueRun,
} from '../../../src/change-requests/infrastructure/agents/execution/session-continuation.js';
import { getLogger } from '../../../src/logger.js';
import { EveryoneGrants } from '../../../src/organization/core/grants/EveryoneGrants.js';
import {
  SESSION_MAX_TOOL_CALLS,
  SESSION_MAX_TURNS,
} from '../../../src/platform/core/domain/settings/sessions.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeAgentSessionLog } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionLog.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakePromptResolver } from '../../../src/shared/core/ports/__fakes__/FakePromptResolver.js';
import type { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { sessionEvent } from '../../_helpers/session-events.js';
import { TestStepIns } from '../../_helpers/store-records.js';
import { buildTestApp, resetAllPorts } from '../../integration/_setup.js';

const CR = '0c0c0c0c-0000-4000-8000-000000000007';
const HEADLESS = '00000000-0000-4000-8000-000000000048';
const SEAT: SessionSeat = {
  changeRequestId: CR,
  stepId: 'design--solution_architect',
  phaseId: null,
  cycle: 1,
  activityType: 'solution_architect',
  member: null,
};
const KEY = seatSessionKey(SEAT);
const CONVERSATION = headlessRunConversationId(KEY) ?? '';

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

function seededAgent(id: string): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
  const at = new Date('2026-10-19T00:00:00.000Z');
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
    createdAt: at,
    updatedAt: at,
  });
}

const AGENT = seededAgent(HEADLESS);
const CONFIG = agentConfigForAssignment(AGENT);

function ctx(over: Partial<AgentContext> = {}): AgentContext {
  return {
    correlationId: 'corr-1',
    activityType: 'solution_architect',
    activityRecordId: 'rec-1',
    changeRequestId: CR,
    changeRequestNumber: 1,
    changeRequestTitle: 'Title',
    changeRequestSlug: 'title',
    changeRequestBranch: 'feature/cr-1-title',
    repositoryId: 'repo-1',
    repositoryName: 'repo',
    worktreePath: '/wt',
    crDocsDir: '/wt/_rogo/change-requests/CR-1-title',
    activityRole: 'designer',
    activityOutputShape: 'document',
    structuredContract: null,
    stepKey: 'design--solution_architect/cycle-1',
    priorOutputs: {},
    stepParameters: {},
    decisionMemory: [],
    documents: null,
    files: { requirements: null, design: null, plan: null, phasePlan: null },
    reviewComments: [],
    history: '',
    phase: null,
    areas: null,
    agentConfig: CONFIG,
    seat: SEAT,
    ...over,
  };
}

describe('the steer chat on a stopped run', () => {
  let leases: InMemorySessionLeaseStore;
  let anchors: InMemoryHostedSessionStore;
  let host: HostedSessions;
  let sessions: FakeAgentSessionRunner;
  let log: FakeAgentSessionLog;
  let conversations: FakeConversationStore;
  let stepIns: TestStepIns;
  let chat: StepInChat;
  let worker: FakeClaudeCodeRunner;
  let settings: FakeSettings;

  beforeEach(async () => {
    ({ settings } = buildTestApp());
    leases = new InMemorySessionLeaseStore();
    registerSessionLeaseStore(leases);
    anchors = new InMemoryHostedSessionStore(() => leases);
    registerHostedSessionStore(anchors);
    host = new HostedSessions(getLogger(), 10, 0, anchors, {
      leases: () => leases,
      identity: { hostname: 'api-box', bootId: 'boot-1' },
      timings: TIMINGS,
    });
    // The chat's session resumes the run's: the provider keeps its id.
    sessions = new FakeAgentSessionRunner([sessionEvent.started('fake-session')]);
    registerAgentSessionRunner(sessions);
    log = new FakeAgentSessionLog(createInMemoryStore());
    conversations = new FakeConversationStore();
    await conversations.create({
      id: CONVERSATION,
      purpose: HEADLESS_RUN_PURPOSE,
      type: 'activity_record',
      ref: { changeRequestId: CR, activityRecordId: 'rec-1' },
      customerId: null,
      openedBy: null,
      activityType: 'solution_architect',
      agentId: HEADLESS,
      sessionKey: KEY,
    });
    stepIns = new TestStepIns();
    chat = new StepInChat({
      host: () => host,
      conversations: () => conversations,
      anchors: () => anchors,
      log: () => log,
      stepIns: () => stepIns,
      agentOf: (id) => Promise.resolve(id === HEADLESS ? AGENT : null),
      logger: getLogger(),
    });
    registerChatHold('step_in', (target) => chat.holdOpen(target));
    worker = new FakeClaudeCodeRunner();
  });

  afterEach(async () => {
    await host.shutdown();
    resetChatHolds();
    resetAgentSessionRunner();
    resetHostedSessionStore();
    resetAllPorts();
  });

  // The worker's run, stopped for a step-in: its drive keeps the anchor.
  async function stoppedRun(): Promise<string> {
    worker.setHandler(() => ({ finalText: 'Looking.', stopReason: 'stepped_in' }));
    await new ClaudeCodeHeadlessAgent(CONFIG, new FakePromptResolver(), worker).execute(ctx());
    const row = await stepIns.create({
      changeRequestId: CR,
      activityRecordId: 'rec-1',
      stepKey: 'design--solution_architect/cycle-1',
      phaseId: null,
      mode: 'steer',
      requestedBy: 'ann',
      conversationId: CONVERSATION,
      outcome: 'pending',
    });
    await stepIns.transition(row.id, ['pending'], 'stopped');
    return row.id;
  }

  const view = async () => {
    const found = await chat.find(CONVERSATION);
    if (found === null) throw new Error('no conversation');
    return found;
  };

  it('the composer is on while any hold is open, off when none is', async () => {
    await expect(chat.accept(await view())).rejects.toMatchObject({ code: 'NO_HOLD' });
    const stepInId = await stoppedRun();
    await expect(chat.accept(await view())).resolves.toBeUndefined();
    await stepIns.transition(stepInId, ['stopped'], 'carried_on');
    await expect(chat.accept(await view())).rejects.toBeInstanceOf(ConversationRefusedError);
    // 05's ask holds it open too.
    registerChatHold('ask', () => Promise.resolve(true));
    await expect(chat.accept(await view())).resolves.toBeUndefined();
  });

  it('worker → chat → idle park → re-open → carried-on worker: one anchor, one epoch chain', async () => {
    const stepInId = await stoppedRun();
    expect(anchors.rows.get(KEY)).toMatchObject({
      providerSessionId: 'fake-session',
      endReason: 'stepped_in',
    });
    const epochs = [leases.rows.get(KEY)?.epoch];

    // The person's first message opens the chat, resuming the run's session.
    await chat.open(await view(), 'What are you unsure about?');
    expect(host.isOpen(KEY)).toBe(true);
    const opened = sessions.opened.at(-1);
    expect(opened).toMatchObject({
      resume: 'fake-session',
      initialPrompt: 'What are you unsure about?',
      sessionKey: KEY,
      cwd: '/wt',
      model: CONFIG.model,
      tools: ['Read', 'Grep', 'Glob'],
      allowedTools: ['Read', 'Grep', 'Glob'],
      // `sessions.maxTurns`' default (agent-run-caps-as-settings 2.4): the chat had none before.
      maxTurns: 1000,
    });
    epochs.push(leases.rows.get(KEY)?.epoch);

    // 02's idle park, then the next message re-opens it.
    await host.park(KEY, 'idle');
    expect(host.isOpen(KEY)).toBe(false);
    await chat.open(await view(), 'And the migration?');
    expect(sessions.opened.at(-1)?.resume).toBe('fake-session');
    epochs.push(leases.rows.get(KEY)?.epoch);

    // Carry on: the chat's driver closes, then the worker's carried-on drive resumes the session.
    const row = await stepIns.get(stepInId);
    if (row === null) throw new Error('no row');
    await chat.closeDriver(row);
    expect(host.isOpen(KEY)).toBe(false);
    const { message, freshSection } = carryOnContinuation('ann', 'Use the old table.');
    worker.setHandler(() => ({ finalText: '# Design' }));
    await new ClaudeCodeHeadlessAgent(CONFIG, new FakePromptResolver(), worker).execute(
      continueRun(ctx({ activityRecordId: 'rec-2' }), {
        anchorSeat: SEAT,
        message,
        freshSection,
        trigger: 'carry_on',
      }),
    );
    expect(worker.calls.at(-1)).toMatchObject({ resume: 'fake-session', prompt: message });
    epochs.push(leases.rows.get(KEY)?.epoch);

    // One key, its epochs strictly rising: never two drivers at once.
    expect(epochs.every((e) => typeof e === 'number')).toBe(true);
    const numbers = epochs.map(Number);
    expect(numbers).toEqual([...numbers].toSorted((a, b) => a - b));
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  // 11 R5.4: the steer chat's open mounts the `headless_run` purpose's toolsets for the person who
  // stepped in (the conversation's opener); with no mount registered its params are today's (above).
  it('mounts the stepped-in chat’s Rogo toolsets, its redo preview among them', async () => {
    await stoppedRun();
    registerConversationPurpose(chat.purpose());
    registerConversationToolsets(
      new ConversationToolsetsService({
        access: getConversationAccess,
        log: () => log,
      }),
    );
    await chat.open({ ...(await view()), openedBy: 'ann' }, 'What are you unsure about?');
    const opened = sessions.opened.at(-1);
    expect(opened?.toolsets?.map((server) => server.serverName)).toEqual(['rogo-cr', 'rogo-ops']);
    expect(opened?.allowedTools).toEqual([
      'Read',
      'Grep',
      'Glob',
      ...STEP_IN_TOOLSETS.map((ref) => `mcp__${ref.toolset}__${ref.tool}`),
    ]);
    expect(opened?.allowedTools).toContain('mcp__rogo-cr__redo_preview');
  });

  it('caps the chat at sessions.maxTurns set for the conversation’s customer', async () => {
    const customer = '00000000-0000-4000-8000-0000000000c1';
    const row = conversations.rows.get(CONVERSATION);
    if (row === undefined) throw new Error('no conversation');
    conversations.rows.set(CONVERSATION, { ...row, customerId: customer });
    await settings.override(SESSION_MAX_TURNS, 14, { level: 'customer', id: customer });
    await stoppedRun();
    await chat.open(await view(), 'What are you unsure about?');
    expect(sessions.opened.at(-1)?.maxTurns).toBe(14);
  });

  it('caps a chat on a run whose anchor ran on dsh at sessions.maxToolCalls', async () => {
    await settings.override(SESSION_MAX_TURNS, 14);
    await settings.override(SESSION_MAX_TOOL_CALLS, 31);
    await stoppedRun();
    const row = anchors.rows.get(KEY);
    if (row === undefined) throw new Error('no anchor');
    anchors.rows.set(KEY, { ...row, tuple: { ...row.tuple, harness: 'dsh' } });
    await chat.open(await view(), 'What are you unsure about?');
    expect(sessions.opened.at(-1)?.maxTurns).toBe(31);
  });

  it('closeDriver: idempotent with no live session; refused while a turn is in flight', async () => {
    const stepInId = await stoppedRun();
    const row = await stepIns.get(stepInId);
    if (row === null) throw new Error('no row');
    await expect(chat.closeDriver(row)).resolves.toBeUndefined();
    await expect(chat.closeDriver(row)).resolves.toBeUndefined();

    await chat.open(await view(), 'Why the new table?');
    await log.append(KEY, {
      ...sessionEvent.status('thinking'),
      id: 'e-1',
      turnId: 't1',
      ts: new Date().toISOString(),
    });
    await expect(chat.closeDriver(row)).rejects.toMatchObject({ code: 'CHAT_MID_TURN' });
    expect(host.isOpen(KEY)).toBe(true);
    await log.append(KEY, {
      ...sessionEvent.status('idle'),
      id: 'e-2',
      turnId: 't1',
      ts: new Date().toISOString(),
    });
    await chat.closeDriver(row);
    expect(host.isOpen(KEY)).toBe(false);
  });

  it('a run with no session to resume, or on a `checked` harness, has no steer chat', async () => {
    await expect(chat.open(await view(), 'hello')).rejects.toMatchObject({
      code: 'NOT_RESUMABLE',
    });
    await stoppedRun();
    const row = anchors.rows.get(KEY);
    if (row === undefined) throw new Error('no anchor');
    anchors.rows.set(KEY, { ...row, tuple: { ...row.tuple, harness: 'codex' } });
    await expect(chat.open(await view(), 'hello')).rejects.toMatchObject({
      code: 'NOT_AVAILABLE',
    });
  });

  // Intended change (12, A2): the rules are declared and `ConversationAccess` evaluates them; under
  // `EveryoneGrants` any person still reads and writes, and a System is still refused PERSON_ONLY.
  it('is the `headless_run` purpose on the step key: read by anyone, written by a person', async () => {
    const purpose = chat.purpose();
    expect(purpose.id).toBe('headless_run');
    expect(purpose.keyPrefix).toBe('step');
    expect(purpose.access).toMatchObject({
      read: 'cr.view',
      write: 'cr.process',
      join: 'cr.view',
      others: { code: 'PERSON_ONLY' },
    });
    const conv = await view();
    registerConversationPurpose(purpose);
    const access = new ConversationAccessService({
      conversations: () => ({ find: () => Promise.resolve(conv) }) as never,
      grants: () => new EveryoneGrants(),
    });
    const ann = { kind: 'person', sub: 'ann' } as const;
    expect(await access.canRead(ann, conv)).toEqual({ ok: true });
    expect(await access.canWrite(ann, conv)).toEqual({ ok: true });
    resetConversationPurposes();
    // Intended change (11 R5.4): the chat reads its CR through `rogo-cr` and `rogo-ops`.
    expect(purpose.toolsets?.(conv)).toEqual(STEP_IN_TOOLSETS);
  });
});
