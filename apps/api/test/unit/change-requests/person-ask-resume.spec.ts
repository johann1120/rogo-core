// 05-asking-the-person, "Engine, host and executor edits": what the real ActivityExecutor does
// about a run's asks of the person around one attempt, over a stub Prisma and the in-memory fakes —
// and 01's driver keeping the asking session for the answer.
//
//   - a run whose type the frozen settings list may ask: its cap, the step key's asks so far, what
//     the person already answered in this step (any cycle); none when not listed, nor a member
//   - a run that asked: the record closes `asked`, ready to capture, nothing delivered
//   - a re-run with `answerTo`: the asking session carried on (`continueRun`, trigger `answer`) with
//     the answers, a fresh section of every answered ask of the step key, the draft picked up from
//     the asking record, the ask stamped delivered; an unanswered ask fails the run
//   - a drafted ask with no ticket (a worker died between the ask and its ticket) is withdrawn
//   - the driver: a drive that ended on its ask keeps the anchor (`asked`); the answer's drive
//     resumes it with the answers (a refused resume starting fresh with the section is the
//     driver's one branch, held by session-continuation.spec.ts)

import type { PrismaClient } from '@prisma/client';
import type { PersonAskShownItem } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import {
  type SessionSeat,
  seatSessionKey,
} from '../../../src/agent-execution/core/domain/session-anchor.js';
import { InMemorySessionLeaseStore } from '../../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import type { RunParams } from '../../../src/agent-execution/core/ports/HeadlessAgentRunner.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { HeadlessSessionDriver } from '../../../src/agent-execution/infrastructure/agents/sessions/HeadlessSessionDriver.js';
import { InMemoryHostedSessionStore } from '../../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import { priorItemsOf } from '../../../src/change-requests/core/human-loop/asks/ask-person-for.js';
import { askProblems } from '../../../src/change-requests/core/human-loop/asks/rules.js';
import { getArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerPersonAskStore,
  resetPersonAskStore,
} from '../../../src/change-requests/core/ports/PersonAsks.port.js';
import { userMessageSections } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { AskNotAnsweredError } from '../../../src/change-requests/infrastructure/agents/execution/person-ask-attempt.js';
import { getLogger } from '../../../src/logger.js';
import { getFrozenSettings } from '../../../src/platform/core/ports/FrozenSettings.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeClaudeCodeRunner } from '../../../src/shared/core/ports/__fakes__/FakeClaudeCodeRunner.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import type { FakeFrozenSettings } from '../../../src/shared/core/ports/__fakes__/FakeFrozenSettings.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import { TestPersonAsks } from '../../_helpers/store-asks.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

type Json = Record<string, unknown>;

// A seeded headless agent (anthropic, no chain), assigned the step.
const HEADLESS = '00000000-0000-4000-8000-000000000048';
const CREATED = new Date('2026-10-19T00:00:00.000Z');
const ACTIVITY = 'solution_architect';
const STEP = 'design';
const STEP_ID = `${STEP}--${ACTIVITY}`;
const SLOT = `${STEP_ID}/cycle-1`;
const RECORD = 'b0000000-0000-4000-8000-0000000000b1';

function seededAgent(id: string): Agent {
  const seed = SEED_AGENTS.find((s) => s.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
  const entry = SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null;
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
    createdAt: CREATED,
    updatedAt: CREATED,
  });
}

// What the agent saw and does.
const agent: {
  contexts: AgentContext[];
  run: (context: AgentContext) => Promise<AgentResult>;
} = {
  contexts: [],
  run: () => Promise.resolve({ status: 'success', outputData: null, artifacts: [] }),
};

class Scripted extends BaseAgent {
  protected doExecute(context: AgentContext): Promise<AgentResult> {
    agent.contexts.push(context);
    return agent.run(context);
  }
}

interface Stub {
  updates: { id: string; data: Json }[];
}

function stubPrisma(s: Stub): PrismaClient {
  return {
    activityRecord: {
      create: (args: { data: Json & { id: string } }) =>
        Promise.resolve({ id: args.data.id, attemptNumber: 1 }),
      upsert: (args: { create: Json & { id: string } }) =>
        Promise.resolve({ id: args.create.id, attemptNumber: 1 }),
      update: (args: { where: { id: string }; data: Json }) => {
        s.updates.push({ id: args.where.id, data: args.data });
        return Promise.resolve({ id: args.where.id, attemptNumber: 1 });
      },
      findUnique: () => Promise.resolve({ outputData: null }),
      findMany: () => Promise.resolve([]),
      findFirst: () => Promise.resolve(null),
    },
  } as unknown as PrismaClient;
}

let harness: TestHarness;
let asks: TestPersonAsks;
let crId: string;
let publisher: FakeEventPublisher;

beforeEach(async () => {
  harness = buildTestApp();
  harness.store.agents.set(HEADLESS, seededAgent(HEADLESS));
  for (const [key, assignment] of harness.store.activityAgents) {
    if (
      assignment.activityType === ACTIVITY ||
      assignment.activityType === 'developer' ||
      assignment.activityType === 'detailed_design'
    ) {
      harness.store.activityAgents.set(key, { ...assignment, agentId: HEADLESS });
    }
  }
  (getAgentFactory() as FakeAgentFactory).registerCreator(
    'headless:claude_code',
    (config) => new Scripted(config),
  );
  agent.contexts = [];
  agent.run = () => Promise.resolve({ status: 'success', outputData: null, artifacts: [] });
  asks = new TestPersonAsks(harness.store);
  registerPersonAskStore(asks);
  publisher = new FakeEventPublisher(harness.store);
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
    'tester',
  );
  crId = cr.id;
});

afterEach(() => {
  vi.restoreAllMocks();
  resetPersonAskStore();
  resetAllPorts();
});

function input(over: Partial<ExecuteActivityInput> = {}): ExecuteActivityInput {
  return {
    correlationId: 'corr_person_ask',
    activityType: ACTIVITY,
    changeRequestId: crId,
    stepId: STEP,
    recordId: RECORD,
    ...over,
  };
}

const ITEM: PersonAskShownItem = {
  item: {
    kind: 'question',
    id: 'q1',
    question: 'Which retry policy?',
    why: 'None given.',
    affects: ['design.retries'],
    context: 'The brief names none.',
    options: [
      { id: 'a', label: 'Exponential', detail: '', recommended: true, reason: 'Safer' },
      { id: 'b', label: 'Fixed', detail: '' },
    ],
  },
  mark: 'ask',
};
const ASKING = 'a0000000-0000-4000-8000-0000000000a9';

function listed(maxPerStep = 3): void {
  (getFrozenSettings() as FakeFrozenSettings).snapshots.set(crId, {
    'workflow.askPerson.activities': [ACTIVITY],
    'workflow.askPerson.maxPerStep': maxPerStep,
  });
}

async function anAsk(
  over: { stepKey?: string; answered?: boolean; ticketId?: string | null } = {},
) {
  const row = await asks.create({
    changeRequestId: crId,
    phaseId: null,
    activityType: ACTIVITY,
    stepKey: over.stepKey ?? SLOT,
    activityRecordId: ASKING,
    state: 'drafted',
    sessionKey: 'step:s',
    items: [ITEM],
    judge: { status: 'judged', tries: 1, verdicts: [] },
  });
  if (over.ticketId !== null) {
    await asks.markAsked(row.id, { ticketId: over.ticketId ?? `t-${row.id}`, sessionId: 'ses-1' });
  }
  if (over.answered !== false && over.ticketId !== null) {
    await asks.storeAnswers(row.id, [{ itemId: 'q1', answer: { optionId: 'b' } }], 'ann', CREATED);
  }
  return row.id;
}

const asked = (askId: string): AgentResult => ({
  status: 'waiting',
  waiting: {
    ticketId: `t-${askId}`,
    slot: { changeRequestId: crId, phaseId: null, activityType: ACTIVITY, stepKey: SLOT },
    ask: { askId },
  },
  outputData: null,
  artifacts: [],
});

describe('the executor and a run that may ask the person', () => {
  it('keeps the ask judge’s captured retry, fallback and slot-wait settings on the run', async () => {
    (getFrozenSettings() as FakeFrozenSettings).snapshots.set(crId, {
      'workflow.askPerson.activities': [ACTIVITY],
      'workflow.askPerson.judgeTries': 7,
      'workflow.askPerson.judgeMaxFallbacks': 0,
      'workflow.askPerson.judgeSlotWaitMs': 29,
    });
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());
    expect(agent.contexts[0]?.askPerson).toMatchObject({
      judgeMaxAttempts: 7,
      judgeMaxFallbacks: 0,
      judgeSlotWaitMs: 29,
    });
  });

  it('a listed type: its cap, the step key’s asks so far, and what was answered in any cycle', async () => {
    listed(2);
    await anAsk();
    await anAsk({ stepKey: `${STEP_ID}/cycle-2`, answered: false });
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());
    const [context] = agent.contexts;
    expect(context?.askPerson).toEqual({
      maxPerStep: 2,
      judgeDeadlineMs: 120_000,
      judgeMaxAttempts: 3,
      judgeMaxFallbacks: 2,
      judgeSlotWaitMs: 3000,
      askedSoFar: 1,
      priorItems: ['Which retry policy?'],
    });
  });

  it('a type not listed, and a panel member, are told nothing', async () => {
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());
    listed();
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(
      input({ panel: { role: 'member', key: 'm1', agentId: HEADLESS } as never }),
    );
    expect(agent.contexts.map((c) => c.askPerson)).toEqual([undefined, undefined]);
  });

  it('a run that asked: the record closes `asked`, ready to capture, and nothing is delivered', async () => {
    const persisted = vi.spyOn(getArtifactPersister(), 'persistStepOutput');
    agent.run = () => Promise.resolve(asked('ask-1'));
    const s: Stub = { updates: [] };
    const out = await executorOver(publisher, stubPrisma(s)).execute(input());
    expect(out.result.waiting?.ask).toEqual({ askId: 'ask-1' });
    const closed = s.updates.find((u) => 'status' in u.data);
    expect(closed?.data['status']).toBe('asked');
    expect('outputData' in (closed?.data ?? {})).toBe(false);
    expect(s.updates.some((u) => u.data['captureReadyAt'] instanceof Date)).toBe(true);
    expect(persisted).not.toHaveBeenCalled();
  });

  it('answerTo: the asking session carried on with the answers, its draft picked up, trigger answer', async () => {
    const askId = await anAsk();
    const s: Stub = { updates: [] };
    await executorOver(publisher, stubPrisma(s)).execute(input({ answerTo: askId }));
    const [context] = agent.contexts;
    expect(context?.continuation?.message).toContain('The person answered what you asked');
    expect(context?.continuation?.message).toContain('chose "Fixed"');
    expect(context?.continuation?.freshSection).toMatch(/^## Answers from the person/);
    expect(context?.hydrateFrom).toBe(ASKING);
    expect(context?.seat).toMatchObject({ changeRequestId: crId, activityType: ACTIVITY });
    expect((await asks.get(askId))?.deliveredAt).toBeInstanceOf(Date);
    const closed = s.updates.find((u) => 'trigger' in u.data);
    expect(closed?.data['trigger']).toMatchObject({ trigger: 'answer' });
  });

  it('answerTo an ask that holds no answers fails the run, the agent never asked', async () => {
    const askId = await anAsk({ answered: false });
    const s: Stub = { updates: [] };
    await expect(
      executorOver(publisher, stubPrisma(s)).execute(input({ answerTo: askId })),
    ).rejects.toBeInstanceOf(AskNotAnsweredError);
    expect(agent.contexts).toHaveLength(0);
  });

  it('a drafted ask with no ticket is withdrawn at the next run of its step key', async () => {
    const stale = await anAsk({ ticketId: null });
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());
    expect((await asks.get(stale))?.state).toBe('withdrawn');
  });
});

// The run's `person_answers` section of its user message.
function answersIn(context: AgentContext | undefined): string | undefined {
  return context === undefined
    ? undefined
    : userMessageSections(context).find((section) => section.name === 'person_answers')?.text;
}

// B-23: an answer is a fact about the change request, not about the step that asked — every run's
// prompt carries every answered ask (its `person_answers` section), and a repeat of an answered
// question is refused wherever it is asked again.
describe('an answer reaches every later run of the change request (B-23)', () => {
  it('an answer at the design step is in the detailed-design step’s prompt', async () => {
    await anAsk();
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(
      input({
        activityType: 'detailed_design',
        stepId: 'detail',
        recordId: 'b0000000-0000-4000-8000-0000000000d1',
      }),
    );
    const text = answersIn(agent.contexts[0]);
    expect(text).toMatch(/^## What the person already answered/);
    expect(text).toContain(`Asked at ${ACTIVITY} (\`${SLOT}\`):`);
    expect(text).toContain('On "Which retry policy?" the person chose "Fixed".');
  });

  it('a redo of the asking step gets it, without carrying an answer', async () => {
    await anAsk();
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(
      input({ recordId: 'b0000000-0000-4000-8000-0000000000d2' }),
    );
    expect(agent.contexts[0]?.continuation).toBeUndefined();
    expect(answersIn(agent.contexts[0])).toContain('chose "Fixed"');
  });

  it('a second run of the change request gets it: the ask of an earlier run is still read', async () => {
    // The asking record ran in the CR's first run; the store keeps every run's asks.
    await anAsk();
    expect((await asks.listForChangeRequest(crId)).map((a) => a.activityRecordId)).toEqual([
      ASKING,
    ]);
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(
      input({ recordId: 'b0000000-0000-4000-8000-0000000000d3' }),
    );
    expect(answersIn(agent.contexts[0])).toContain('Which retry policy?');
  });

  it('an unanswered ask is not listed, and nothing answered leaves no section', async () => {
    await anAsk({ answered: false });
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());
    expect(agent.contexts[0]?.personAnswers).toBeUndefined();
    expect(answersIn(agent.contexts[0])).toBeUndefined();
  });

  it('the re-run carrying the answer is told its own step’s answers once, by its continuation', async () => {
    const askId = await anAsk();
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input({ answerTo: askId }));
    expect(agent.contexts[0]?.continuation?.freshSection).toContain('Which retry policy?');
    expect(answersIn(agent.contexts[0])).toBeUndefined();
  });

  it('a repeat of a question answered at another step is refused by askProblems', async () => {
    listed();
    await anAsk();
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(
      input({ stepId: 'design-2', recordId: 'b0000000-0000-4000-8000-0000000000d4' }),
    );
    const prior = agent.contexts[0]?.askPerson?.priorItems ?? [];
    expect(prior).toEqual(['Which retry policy?']);
    expect(priorItemsOf(await asks.listForChangeRequest(crId))).toEqual(prior);
    expect(
      askProblems(
        [ITEM.item],
        prior.map((text) => ({ text })),
      ),
    ).toContain('the person answered it already in this change request');
  });
});

describe('a developer asks for an environment repair and carries on after the answer', () => {
  const PHASE = 'phase-developer';
  const DEVELOPER = 'developer';
  const TASK: PersonAskShownItem = {
    item: {
      kind: 'task',
      id: 'fix-environment',
      task: 'Restore the missing HEALTH_TOKEN checks key',
      purpose: 'The API cannot boot, so the browser smoke check cannot run.',
      steps: ['Set HEALTH_TOKEN in the governed repository checks env file.'],
      expect: 'Say done after the API can boot.',
    },
    mark: 'ask',
  };

  beforeEach(() => {
    harness.store.implementationPhases.set(PHASE, {
      id: PHASE,
      changeRequestId: crId,
      phaseNumber: 1,
      phaseName: 'Implementation',
      status: 'in_progress',
      description: 'Implement and verify the change',
      commitSha: null,
    });
    (getFrozenSettings() as FakeFrozenSettings).snapshots.set(crId, {
      'workflow.askPerson.activities': [DEVELOPER],
      'workflow.askPerson.maxPerStep': 3,
    });
  });

  it('closes the asking attempt without delivery and resumes its provider session with the task answer', async () => {
    const persisted = vi.spyOn(getArtifactPersister(), 'persistStepOutput');
    const artifacts = vi.spyOn(getArtifactPersister(), 'persistArtifacts');
    const { anchors, driver } = drivenBy();
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: 'Developer turn.' }));
    let askId = '';
    agent.run = async (context) => {
      const seat = context.seat;
      if (seat === undefined) throw new Error('developer has no session seat');
      const asking = context.continuation === undefined;
      await driver
        .runner(runner, {
          seat,
          agentId: HEADLESS,
          harness: 'claude_code',
          activityRecordId: context.activityRecordId,
          ...(context.continuation !== undefined && { continuation: context.continuation }),
        })
        .run({
          prompt: 'Implement the phase and run its checks.',
          cwd: context.worktreePath,
          model: 'claude-sonnet-5-5',
          authMode: 'subscription',
          asked: () => asking,
        });
      if (!asking) return { status: 'success', outputData: null, artifacts: [] };
      const row = await asks.create({
        changeRequestId: crId,
        phaseId: PHASE,
        activityType: DEVELOPER,
        stepKey: context.stepKey,
        activityRecordId: context.activityRecordId,
        state: 'drafted',
        sessionKey: seatSessionKey(seat),
        items: [TASK],
        judge: { status: 'judged', tries: 1, verdicts: [] },
      });
      askId = row.id;
      await asks.markAsked(askId, { ticketId: 'ticket-environment', sessionId: 'fake-session' });
      return {
        status: 'waiting',
        waiting: {
          ticketId: 'ticket-environment',
          slot: {
            changeRequestId: crId,
            phaseId: PHASE,
            activityType: DEVELOPER,
            stepKey: context.stepKey,
          },
          ask: { askId },
        },
        outputData: null,
        artifacts: [],
      };
    };
    const s: Stub = { updates: [] };
    const executor = executorOver(publisher, stubPrisma(s));
    const developerInput = input({ activityType: DEVELOPER, stepId: 'implement', phaseId: PHASE });
    const first = await executor.execute(developerInput);
    expect(first.result.status).toBe('waiting');
    expect(first.result.waiting?.ask).toEqual({ askId });
    const [initial] = agent.contexts;
    expect(initial?.askPerson).toMatchObject({ maxPerStep: 3, askedSoFar: 0 });
    expect(initial?.phase?.phaseId).toBe(PHASE);
    expect(s.updates.find((u) => 'status' in u.data)?.data).toMatchObject({ status: 'asked' });
    expect(s.updates.some((u) => 'outputData' in u.data || 'deliveredSha' in u.data)).toBe(false);
    expect(s.updates.some((u) => u.data['captureReadyAt'] instanceof Date)).toBe(true);
    expect(persisted).not.toHaveBeenCalled();
    expect(artifacts).not.toHaveBeenCalled();
    const seat = initial?.seat;
    if (seat === undefined) throw new Error('developer has no session seat');
    expect(anchors.rows.get(seatSessionKey(seat))).toMatchObject({
      endReason: 'asked',
      providerSessionId: 'fake-session',
    });

    await asks.storeAnswers(
      askId,
      [
        {
          itemId: TASK.item.id,
          answer: { done: true, note: 'The checks key is set and the API boots.' },
        },
      ],
      'ann',
      CREATED,
    );
    const second = await executor.execute({ ...developerInput, recordId: ASKING, answerTo: askId });
    expect(second.result.status).toBe('success');
    expect(agent.contexts).toHaveLength(2);
    const resumed = agent.contexts[1];
    expect(resumed?.hydrateFrom).toBe(RECORD);
    expect(resumed?.seat).toEqual(seat);
    expect(resumed?.continuation?.message).toContain(
      'the person did it: The checks key is set and the API boots.',
    );
    expect(resumed?.continuation?.freshSection).toContain('## Answers from the person');
    expect(resumed?.continuation?.freshSection).toContain(
      'Restore the missing HEALTH_TOKEN checks key',
    );
    expect(runner.calls).toHaveLength(2);
    expect(runner.calls[0]?.resume).toBeUndefined();
    expect(runner.calls[1]?.resume).toBe('fake-session');
    expect(runner.calls[1]?.prompt).toBe(resumed?.continuation?.message);
    expect(
      s.updates.find((u) => u.id === ASKING && 'trigger' in u.data)?.data['trigger'],
    ).toMatchObject({ trigger: 'answer' });
    expect((await asks.get(askId))?.deliveredAt).toBeInstanceOf(Date);
  });
});

// 01's driver over in-memory anchors and leases.
function drivenBy() {
  const leases = new InMemorySessionLeaseStore();
  const anchors = new InMemoryHostedSessionStore(() => leases);
  return {
    anchors,
    driver: new HeadlessSessionDriver({
      anchors: () => anchors,
      leases: () => leases,
      logger: getLogger(),
    }),
  };
}

describe('01’s driver and a run that asked the person', () => {
  const SEAT: SessionSeat = {
    changeRequestId: 'cr-drive',
    stepId: STEP_ID,
    phaseId: null,
    cycle: 1,
    activityType: ACTIVITY,
    member: null,
  };
  const DRIVE = {
    seat: SEAT,
    agentId: HEADLESS,
    harness: 'claude_code' as const,
    activityRecordId: 'rec-1',
  };
  const PARAMS: RunParams = {
    prompt: 'Design the change.',
    cwd: '/wt',
    model: 'claude-sonnet-5-5',
    authMode: 'subscription',
  };

  it('a drive that ended on its ask keeps the anchor; the answer’s drive resumes it with the answers', async () => {
    const { anchors, driver } = drivenBy();
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: 'Asked.' }));
    await driver.runner(runner, DRIVE).run({ ...PARAMS, asked: () => true });
    const key = seatSessionKey(SEAT);
    expect(anchors.rows.get(key)).toMatchObject({
      endReason: 'asked',
      providerSessionId: 'fake-session',
    });

    const decided: boolean[] = [];
    await driver
      .runner(runner, {
        ...DRIVE,
        activityRecordId: 'rec-2',
        continuation: {
          message: 'The person answered what you asked: …',
          freshSection: '## Answers from the person\n\n…',
          onResumeDecided: (resumed: boolean) => decided.push(resumed),
        },
      })
      .run(PARAMS);
    const resumed = runner.calls.at(-1);
    expect(resumed?.resume).toBe('fake-session');
    expect(resumed?.prompt).toBe('The person answered what you asked: …');
    expect(decided).toEqual([true]);
  });

  it('a drive that delivered after asking (no `asked`) ends delivered, as before', async () => {
    const { anchors, driver } = drivenBy();
    const runner = new FakeClaudeCodeRunner(() => ({ finalText: 'Done.' }));
    await driver.runner(runner, DRIVE).run({ ...PARAMS, asked: () => false });
    expect(anchors.rows.get(seatSessionKey(SEAT))).toMatchObject({
      endReason: 'delivered',
      providerSessionId: null,
    });
  });
});
