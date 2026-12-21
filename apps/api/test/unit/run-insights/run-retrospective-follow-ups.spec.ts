// Follow-up questions in a retrospective (_plans/cr-retro/run-retrospective-service.md, Phase 5),
// on the real session host and the fake session runner: a person's questions are told in one
// conversation and kept as follow-ups in order, each answered by its turn; a question after the
// conversation closed opens a new one primed with every earlier follow-up; after a restart the
// turn left running is failed and the next question still works; a bot's question is an `ask`,
// answered in the background, and refused for another customer; every ended follow-up is
// announced once.

import pino from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import { CATALOG_AGENT_IDS } from '../../../src/agent-execution/core/assignments/global-default-policy.js';
import { FakeConversationStore } from '../../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import {
  registerAgentSessionRunner,
  resetAgentSessionRunner,
  type SessionEventBody,
} from '../../../src/agent-execution/core/ports/AgentSessionRunner.port.js';
import { HostedSessions } from '../../../src/agent-execution/infrastructure/agents/sessions/HostedSessions.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import type { WorkflowEvent } from '../../../src/change-requests/core/domain/workflow.js';
import type { ChangeRequestSummary } from '../../../src/change-requests/core/ports/ChangeRequestGateway.port.js';
import { registerSettings, resetSettings } from '../../../src/platform/core/ports/Settings.port.js';
import { CheckRegistry } from '../../../src/run-insights/core/run-analysis/checks/rule-check.js';
import { RunConversations } from '../../../src/run-insights/core/run-analysis/conversations/RunConversations.js';
import { InMemoryAnalysisStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryAnalysisStore.js';
import { InMemoryConversationStore } from '../../../src/run-insights/core/run-analysis/ports/__fakes__/InMemoryConversationStore.js';
import type { RunCheckouts } from '../../../src/run-insights/core/run-analysis/ports/RunCheckouts.port.js';
import { RunAnalysisService } from '../../../src/run-insights/core/run-analysis/RunAnalysisService.js';
import { InMemoryRunRecordStore } from '../../../src/run-insights/core/run-record/ports/__fakes__/InMemoryRunRecordStore.js';
import { InMemoryRunRetrospectiveStore } from '../../../src/run-insights/core/run-retrospectives/ports/__fakes__/InMemoryRunRetrospectiveStore.js';
import { RetrospectiveReconciler } from '../../../src/run-insights/core/run-retrospectives/Reconciler.js';
import { RunRetrospectiveService } from '../../../src/run-insights/core/run-retrospectives/RunRetrospectiveService.js';
import { COST } from '../../../src/run-insights/core/run-retrospectives/types/cost.js';
import { defaultRetrospectiveTypes } from '../../../src/run-insights/core/run-retrospectives/types/index.js';
import { analysisKinds } from '../../../src/run-insights/infrastructure/analysis-kinds.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import { FakeAgentSessionRunner } from '../../../src/shared/core/ports/__fakes__/FakeAgentSessionRunner.js';
import { FakeSettings } from '../../../src/shared/core/ports/__fakes__/FakeSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import {
  resetRunConversationsOnBase,
  runConversationsOnBase,
} from '../../_helpers/run-conversation-base.js';
import { writeFixtureRecord } from '../../_helpers/run-records.js';
import { sessionEvent } from '../../_helpers/session-events.js';
import { withInMemorySessionLeases } from '../../_helpers/session-leases.js';

withInMemorySessionLeases();

const CUSTOMER = '00000000-0000-4000-8000-0000000000a1';
const OTHER = '00000000-0000-4000-8000-0000000000a2';
const REPO = '00000000-0000-4000-8000-0000000000b1';
const logger = pino({ level: 'silent' });
const noop = (): void => {
  // the relay attaches nothing here
};
const ADA = { sub: 'auth0|ada' };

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

function summary(id: string): ChangeRequestSummary {
  return {
    projection: { generation: 0, seq: 1, updatedAt: new Date(0).toISOString() },
    unreadable: null,
    id,
    number: 12,
    displayNumber: 'CR-12',
    repositoryId: REPO,
    repositoryName: 'repo',
    title: 'Add a probe',
    status: 'completed',
    state: null,
    stage: null,
    waitingForYou: false,
    prUrl: null,
    completedAt: null,
    updatedAt: '2026-10-05T00:00:00.000Z',
    startedBy: null,
  };
}

// The stores outlive a restart; everything built on them does not.
interface Stores {
  records: InMemoryRunRecordStore;
  analyses: InMemoryAnalysisStore;
  conversations: InMemoryConversationStore;
  // The base conversation's rows (03, 1.0), one table in Postgres beside the run-analysis one.
  baseRows: FakeConversationStore;
  retrospectives: InMemoryRunRetrospectiveStore;
  crs: Map<string, ChangeRequestSummary>;
}

function boot(stores: Stores, runner: FakeAgentSessionRunner, published: WorkflowEvent[]) {
  const host = new HostedSessions(logger, 10, 0, new InMemoryHostedSessionStore());
  host.attachRelay({ attach: noop, recordOwnerEvent: () => Promise.resolve() });
  const conversations = runConversationsOnBase(
    { host: host, rows: stores.baseRows },
    (base) =>
      new RunConversations({
        base,
        conversations: stores.conversations,
        rows: () => stores.baseRows,
        analyses: stores.analyses,
        host: () => host,
        reads: () => ({
          reader: stores.records,
          catalog: stores.records,
          findings: stores.analyses,
          analyses: stores.analyses,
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
  const analysis = new RunAnalysisService({
    conversations,
    reader: stores.records,
    catalog: stores.records,
    snapshots: { snapshot: () => Promise.resolve(null) },
    analyses: stores.analyses,
    findings: stores.analyses,
    checks: new CheckRegistry(),
    launcher: { launch: () => Promise.resolve() },
    kinds: analysisKinds(),
    logger,
  });
  const service = new RunRetrospectiveService({
    analysis,
    store: stores.retrospectives,
    types: defaultRetrospectiveTypes(),
    crs: { summaries: (ids) => Promise.resolve(ids.flatMap((id) => stores.crs.get(id) ?? [])) },
    customerOfRepository: () => Promise.resolve(CUSTOMER),
    logger,
  });
  const reconciler = new RetrospectiveReconciler({
    service,
    analysis,
    store: stores.retrospectives,
    events: {
      publish: (event) => {
        published.push(event);
        return Promise.resolve();
      },
    },
    logger,
  });
  return { host, conversations, analysis, service, reconciler, runner };
}

describe('follow-up questions in a retrospective', () => {
  let stores: Stores;
  let runner: FakeAgentSessionRunner;
  let published: WorkflowEvent[];
  let app: ReturnType<typeof boot>;
  let retrospectiveId: string;

  beforeEach(async () => {
    // A conversation's session reads its turn cap from the session settings when it opens.
    registerSettings(new FakeSettings());
    runner = new FakeAgentSessionRunner();
    registerAgentSessionRunner(runner);
    const analyses = new InMemoryAnalysisStore();
    stores = {
      records: new InMemoryRunRecordStore(),
      analyses,
      conversations: new InMemoryConversationStore(),
      baseRows: new FakeConversationStore(),
      retrospectives: new InMemoryRunRetrospectiveStore({ findings: () => analyses.findings }),
      crs: new Map(),
    };
    published = [];
    app = boot(stores, runner, published);
    const { crId } = await writeFixtureRecord(stores.records, {
      customerId: CUSTOMER,
      repositoryId: REPO,
      attempts: [{ id: 'a1', activityType: 'developer' }],
    });
    stores.crs.set(crId, summary(crId));
    // A finished cost retrospective with one finding.
    const r = await app.service.request(crId, COST, { kind: 'person', id: ADA.sub }, 'manual');
    retrospectiveId = r.id;
    await analyses.add([
      {
        id: 'f-1',
        analysisId: r.analysisId ?? '',
        recordId: r.recordId,
        source: 'model',
        checkOrKind: COST,
        step: 'developer',
        category: 'failed_attempt',
        target: 'rogo_prompt',
        key: 'max-turns',
        severity: 'major',
        title: 'The developer ran out of turns',
        suggestion: 'Raise the cap for this step',
        fingerprint: 'fp-1',
        evidence: [{ attempt: 'a1#1' }],
      },
    ]);
    await analyses.end(r.analysisId ?? '', {
      state: 'answered',
      answerText: 'Most of the cost was one failed developer attempt.',
      answer: null,
      evidence: [],
    });
  });

  afterEach(() => {
    resetAgentSessionRunner();
    resetRunConversationsOnBase();
    resetSettings();
  });

  // Opens the session's stream as the relay would, and ends its opening turn.
  async function opened(key: string | null) {
    if (key === null) throw new Error('a person’s question has a session');
    drain(app.host, key);
    const session = runner.lastSession;
    if (session === undefined) throw new Error('no session opened');
    for (const e of turn(sessionEvent.text('Ready.'))) session.pushEvent(e);
    await settle();
    return session;
  }

  const answered = () =>
    published.filter((e) => e.type === 'cr.retrospective.answered').map((e) => e.data);

  it('keeps a person’s questions in one conversation, in order, each answered by its turn', async () => {
    runner.setScript([sessionEvent.started('prov-1')]);
    const first = await app.service.followUp(retrospectiveId, 'Why did it run out?', ADA);
    const session = await opened(first.sessionKey);
    const second = await app.service.followUp(retrospectiveId, 'Would a cap of 400 do?', ADA);
    expect(second.conversationId).toBe(first.conversationId);
    expect([first.seq, second.seq]).toEqual([1, 2]);
    expect(runner.opened).toHaveLength(1);
    // The conversation is primed with the retrospective.
    expect(runner.opened[0]?.initialPrompt).toContain(
      'Most of the cost was one failed developer attempt.',
    );
    expect(runner.opened[0]?.initialPrompt).toContain('The developer ran out of turns');

    // The second is queued behind the first and answered after it.
    for (const e of turn(sessionEvent.text('It read the same files again.'))) session.pushEvent(e);
    await settle();
    await app.reconciler.tick();
    expect(answered()).toEqual([
      { retrospectiveId, seq: 1, analysisId: first.analysisId, state: 'answered' },
    ]);
    for (const e of turn(sessionEvent.text('Yes, with room to spare.'))) session.pushEvent(e);
    await settle();
    await app.reconciler.tick();
    await app.reconciler.tick();
    expect(answered()).toHaveLength(2);

    const [view] = (await app.service.page(stores.crs.keys().next().value ?? '')).retrospectives;
    expect(
      view?.followUps.map((f) => [f.seq, f.askedBy.kind, f.question, f.answer, f.citationsChecked]),
    ).toEqual([
      [1, 'person', 'Why did it run out?', 'It read the same files again.', false],
      [2, 'person', 'Would a cap of 400 do?', 'Yes, with room to spare.', false],
    ]);
  });

  it('opens a new conversation when the last one closed, primed with every earlier follow-up', async () => {
    runner.setScript([sessionEvent.started('prov-1')]);
    const first = await app.service.followUp(retrospectiveId, 'Why did it run out?', ADA);
    const session = await opened(first.sessionKey);
    const bot = await app.service.ask(retrospectiveId, 'Was it the same in CR-11?', {
      systemId: 'sys-1',
      customerId: CUSTOMER,
    });
    for (const e of turn(sessionEvent.text('It read the same files again.'))) session.pushEvent(e);
    await settle();
    await stores.analyses.end(bot.analysisId, {
      state: 'answered',
      answerText: 'Yes, the same step ran out there too.',
      answer: null,
      evidence: [],
    });
    await app.analysis.closeConversation(first.conversationId ?? '');

    runner.setScript([sessionEvent.started('prov-2')]);
    const third = await app.service.followUp(retrospectiveId, 'So what do we change?', ADA);
    expect(third.conversationId).not.toBe(first.conversationId);
    expect(third.seq).toBe(3);
    expect(runner.opened).toHaveLength(2);
    const primer = runner.opened[1]?.initialPrompt ?? '';
    expect(primer).toContain('Q1 (person): Why did it run out?');
    expect(primer).toContain('A1: It read the same files again.');
    expect(primer).toContain('Q2 (system): Was it the same in CR-11?');
    expect(primer).toContain('A2: Yes, the same step ran out there too.');
  });

  it('after a restart, fails the turn left running, and the next question still works', async () => {
    runner.setScript([sessionEvent.started('prov-1')]);
    const first = await app.service.followUp(retrospectiveId, 'Why did it run out?', ADA);
    await opened(first.sessionKey);
    const left = await app.service.followUp(retrospectiveId, 'And then?', ADA);

    // The api restarts: new host, new conversations, same stores. The old one shuts down as a
    // SIGTERM has it, parking its session and releasing its lease (01-session-resume, intended
    // change 3), so the new host can take the key.
    await app.host.shutdown();
    app = boot(stores, runner, published);
    await app.analysis.recoverConversations();
    expect((await app.analysis.answerOf(left.analysisId))?.state).toBe('failed');

    runner.setScript([sessionEvent.started('prov-2')]);
    const next = await app.service.followUp(retrospectiveId, 'Once more?', ADA);
    expect(next.seq).toBe(3);
    // The session is opened again with the question as its first prompt; that turn answers it. The
    // base re-opens it in the background (03 4.2: the question goes through `deliver`).
    await vi.waitFor(() => {
      expect(app.host.isOpen(next.sessionKey ?? '')).toBe(true);
    });
    drain(app.host, next.sessionKey ?? '');
    const session = runner.lastSession;
    for (const e of turn(sessionEvent.text('Here it is.'))) session?.pushEvent(e);
    await settle();
    expect(await app.analysis.answerOf(next.analysisId)).toMatchObject({
      state: 'answered',
      answerText: 'Here it is.',
    });
  });

  it('answers a bot’s question in the background, gated, and refuses another customer', async () => {
    const asked = await app.service.ask(retrospectiveId, 'Was it the same in CR-11?', {
      systemId: 'sys-1',
      customerId: CUSTOMER,
    });
    expect(await app.analysis.answerOf(asked.analysisId)).toMatchObject({
      state: 'queued',
      kind: 'run_question@1',
      asker: { kind: 'system', systemId: 'sys-1', customerId: CUSTOMER },
      question: 'Was it the same in CR-11?',
    });
    expect(asked).toMatchObject({ seq: 1, conversationId: null, sessionKey: null });
    await expect(
      app.service.ask(retrospectiveId, 'And ours?', { systemId: 'sys-2', customerId: OTHER }),
    ).rejects.toMatchObject({ code: 'OUTSIDE_CUSTOMER' });

    await stores.analyses.end(asked.analysisId, {
      state: 'answered',
      answerText: 'Yes.',
      answer: null,
      evidence: [],
    });
    await app.reconciler.tick();
    await app.reconciler.tick();
    expect(answered()).toEqual([
      { retrospectiveId, seq: 1, analysisId: asked.analysisId, state: 'answered' },
    ]);
  });

  it('refuses a question in a retrospective that has not finished', async () => {
    const { crId } = await writeFixtureRecord(stores.records, {
      customerId: CUSTOMER,
      repositoryId: REPO,
      attempts: [{ id: 'b1', activityType: 'developer' }],
    });
    stores.crs.set(crId, summary(crId));
    const running = await app.service.request(
      crId,
      COST,
      { kind: 'person', id: ADA.sub },
      'manual',
    );
    await expect(app.service.followUp(running.id, 'Done yet?', ADA)).rejects.toMatchObject({
      code: 'NOT_FINISHED',
    });
  });
});
