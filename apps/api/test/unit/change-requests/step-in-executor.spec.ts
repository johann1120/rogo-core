// 04-join-any-session, "The executor": what the real ActivityExecutor does about a person's step-in
// around one headless attempt, over a stub Prisma and the in-memory fakes.
//
//   - stopped: the record closes `stepped_in` with no failure class, nothing is delivered (no step
//     output), the step-in's row turns `stopped` with the record, its stop wait and 01's anchor,
//     the slot's request is withdrawn, and `cr.activity.completed` says `blocked` + `steppedIn`
//   - too late: a run that delivered while a step-in was pending turns the row `too_late`; an
//     interrupted one keeps it pending, with its request, for the re-run
//   - carry on: the CR's carried-on row is claimed for the first run of the slot's
//     `<stepId>--<activityType>`, the run carries the anchor's session on with the person's words,
//     trigger `carry_on`; whether it resumed is kept; a claim that cannot be read fails the run

import type { PrismaClient } from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../../prisma/seed-agents.js';
import type { AgentContext, AgentResult } from '../../../src/agent-execution/core/domain/agent.js';
import { getAgentFactory } from '../../../src/agent-execution/core/ports/AgentFactory.port.js';
import { BaseAgent } from '../../../src/agent-execution/infrastructure/agents/base-agent.js';
import { WorkerInterruptedError } from '../../../src/change-requests/core/domain/cancellation.js';
import type { ExecuteActivityInput } from '../../../src/change-requests/core/domain/inputs.js';
import { getArtifactPersister } from '../../../src/change-requests/core/ports/ArtifactPersister.port.js';
import {
  registerRunInterventions,
  resetRunInterventions,
} from '../../../src/change-requests/core/ports/RunInterventions.port.js';
import {
  registerStepIns,
  resetStepIns,
} from '../../../src/change-requests/core/ports/StepIns.port.js';
import type { Agent } from '../../../src/shared/core/domain/types.js';
import type { FakeAgentFactory } from '../../../src/shared/core/ports/__fakes__/FakeAgentFactory.js';
import { FakeEventPublisher } from '../../../src/shared/core/ports/__fakes__/FakeEventPublisher.js';
import { mapAgent } from '../../../src/shared/infrastructure/data/prisma/mappers.js';
import { createCrWithBranch } from '../../_helpers/change-requests.js';
import { executorOver } from '../../_helpers/executor-over.js';
import { TestRunInterventions } from '../../_helpers/store-interventions.js';
import { TestStepIns } from '../../_helpers/store-records.js';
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
let stepIns: TestStepIns;
let interventions: TestRunInterventions;
let crId: string;
let publisher: FakeEventPublisher;

beforeEach(async () => {
  harness = buildTestApp();
  harness.store.agents.set(HEADLESS, seededAgent(HEADLESS));
  for (const [key, assignment] of harness.store.activityAgents) {
    if (assignment.activityType === ACTIVITY) {
      harness.store.activityAgents.set(key, { ...assignment, agentId: HEADLESS });
    }
  }
  (getAgentFactory() as FakeAgentFactory).registerCreator(
    'headless:claude_code',
    (config) => new Scripted(config),
  );
  agent.contexts = [];
  stepIns = new TestStepIns();
  interventions = new TestRunInterventions();
  registerStepIns(stepIns);
  registerRunInterventions(interventions);
  publisher = new FakeEventPublisher(harness.store);
  const cr = await createCrWithBranch(
    { repositoryId: TEST_IDS.repositoryId, title: 'Add a ledger', requirements: '# r\n' },
    'tester',
  );
  crId = cr.id;
});

afterEach(() => {
  vi.restoreAllMocks();
  resetStepIns();
  resetRunInterventions();
  resetAllPorts();
});

function input(over: Partial<ExecuteActivityInput> = {}): ExecuteActivityInput {
  return {
    correlationId: 'corr_step_in',
    activityType: ACTIVITY,
    changeRequestId: crId,
    stepId: STEP,
    recordId: RECORD,
    ...over,
  };
}

async function pendingStepIn(): Promise<string> {
  const row = await stepIns.create({
    changeRequestId: crId,
    activityRecordId: 'a0000000-0000-4000-8000-0000000000a1',
    stepKey: SLOT,
    phaseId: null,
    mode: 'steer',
    requestedBy: 'ann',
    conversationId: null,
    outcome: 'pending',
  });
  await interventions.request(crId, SLOT, { stepInId: row.id, by: 'ann', at: 'now' });
  return row.id;
}

function steppedIn(stepInId: string): AgentResult {
  return {
    status: 'blocked',
    steppedIn: { stepInId, by: 'ann' },
    outputData: { shape: 'raw', summary: 'stepped in', rawOutput: '', reason: 'stepped_in' },
    artifacts: [],
  };
}

describe('the executor and a person’s step-in', () => {
  it('a run that stopped: record stepped_in, nothing delivered, row stopped with its anchor', async () => {
    const stepInId = await pendingStepIn();
    const persisted = vi.spyOn(getArtifactPersister(), 'persistStepOutput');
    agent.run = (context) => {
      // The run was watched: its intervention is the slot's.
      expect(context.intervention?.stepIn()?.stepInId).toBe(stepInId);
      return Promise.resolve(steppedIn(stepInId));
    };
    const s: Stub = { updates: [] };
    const out = await executorOver(publisher, stubPrisma(s)).execute(input());

    expect(out.result.status).toBe('blocked');
    expect(out.result.steppedIn).toEqual({ stepInId, by: 'ann' });
    const closed = s.updates.find((u) => 'status' in u.data);
    expect(closed?.data['status']).toBe('stepped_in');
    expect('failureClass' in (closed?.data ?? {})).toBe(false);
    expect(persisted).not.toHaveBeenCalled();

    const row = await stepIns.get(stepInId);
    expect(row).toMatchObject({ outcome: 'stopped', activityRecordId: RECORD });
    expect(row?.stoppedAt).toBeInstanceOf(Date);
    expect(row?.stopWaitMs).toBeGreaterThanOrEqual(0);
    expect(row?.anchor?.key).toMatch(/^step:/);
    expect(row?.anchor?.seat).toMatchObject({ changeRequestId: crId, activityType: ACTIVITY });
    expect(await interventions.pending(crId, SLOT)).toBeNull();

    const completed = harness.store.publishedEvents.find((e) => e.type === 'cr.activity.completed');
    expect(completed?.data).toMatchObject({ status: 'blocked', steppedIn: { stepInId } });
    // On the record: the stop, from the worker, with its wait.
    const fact = harness.audit.events.find((e) => e.type === 'cr.stepped_in');
    expect(fact).toMatchObject({
      subject: { changeRequestId: crId, activityRecordId: RECORD, activityType: ACTIVITY },
      payload: { event: 'stopped', stepInId, mode: 'steer', by: 'ann', activityRecordId: RECORD },
    });
    expect(fact?.type === 'cr.stepped_in' && fact.payload.stopWaitMs).toBe(row?.stopWaitMs);
  });

  it('a note from a copy, taken by the runner, is logged in the run’s thread as the person’s text', async () => {
    await interventions.pushNote(crId, SLOT, {
      text: 'Use the existing table.',
      by: 'ann',
      at: 't',
    });
    let taken: string | null = null;
    agent.run = async (context) => {
      for (let i = 0; i < 50 && taken === null; i += 1) {
        taken = context.intervention?.takeNote() ?? null;
        if (taken === null) await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return { status: 'success', outputData: null, artifacts: [] };
    };
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());

    expect(taken).toBe(
      'A note from ann, who has been looking at your run: Use the existing table.',
    );
    const thread = [...harness.store.agentSessionEvents.entries()].find(([key]) =>
      key.startsWith('step:'),
    );
    expect(thread?.[1].filter((e) => e.kind === 'owner.text')).toEqual([
      expect.objectContaining({ actor: 'owner', text: taken, via: 'note' }),
    ]);
  });

  it('a run that delivered while a step-in was pending: too late, the request withdrawn', async () => {
    const stepInId = await pendingStepIn();
    agent.run = () =>
      Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      });
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(input());
    expect(await stepIns.get(stepInId)).toMatchObject({ outcome: 'too_late' });
    expect(await interventions.pending(crId, SLOT)).toBeNull();
    expect(
      harness.audit.events
        .filter((e) => e.type === 'cr.stepped_in')
        .map((e) => [e.payload.event, e.payload.activityRecordId]),
    ).toEqual([['too_late', RECORD]]);
  });

  it('an interrupted run keeps the step-in pending, with its request, for the re-run', async () => {
    const stepInId = await pendingStepIn();
    agent.run = () => Promise.reject(new WorkerInterruptedError());
    await expect(
      executorOver(publisher, stubPrisma({ updates: [] })).execute(input()),
    ).rejects.toBeInstanceOf(WorkerInterruptedError);
    expect(await stepIns.get(stepInId)).toMatchObject({ outcome: 'pending' });
    expect(await interventions.pending(crId, SLOT)).not.toBeNull();
  });

  it('a failed run ends a pending step-in too late', async () => {
    const stepInId = await pendingStepIn();
    agent.run = () => Promise.reject(new Error('provider down'));
    await expect(
      executorOver(publisher, stubPrisma({ updates: [] })).execute(input()),
    ).rejects.toThrow('provider down');
    expect(await stepIns.get(stepInId)).toMatchObject({ outcome: 'too_late' });
  });

  it('carry on: the first run of the slot claims the row and carries the anchor’s session on', async () => {
    const anchorSeat = {
      changeRequestId: crId,
      stepId: STEP_ID,
      phaseId: null,
      cycle: 2,
      activityType: ACTIVITY,
      member: null,
    };
    const created = await stepIns.create({
      changeRequestId: crId,
      activityRecordId: 'a0000000-0000-4000-8000-0000000000a1',
      stepKey: `${STEP_ID}/cycle-2`,
      phaseId: null,
      mode: 'steer',
      requestedBy: 'ann',
      conversationId: null,
      outcome: 'pending',
    });
    await stepIns.transition(created.id, ['pending'], 'carried_on', {
      anchor: {
        key: 'step:anchor',
        providerSessionId: 'sdk-1',
        harness: 'claude_code',
        model: 'm',
        cwd: '/w',
        agentId: HEADLESS,
        seat: anchorSeat,
      },
      carryOnMessage: 'Use the existing table, not a new one.',
      carriedOnBy: 'Ann',
      carriedOnAt: CREATED,
    });
    agent.run = (context) => {
      context.continuation?.onResumeDecided?.(false);
      return Promise.resolve({
        status: 'success',
        outputData: { shape: 'auto_approved', summary: 's', reason: 'r' },
        artifacts: [],
      });
    };
    const s: Stub = { updates: [] };
    // The re-run starts at cycle 1: the claim is for the slot's step, at any cycle.
    await executorOver(publisher, stubPrisma(s)).execute(input({ cycle: 1 }));

    const [context] = agent.contexts;
    expect(context?.seat).toEqual(anchorSeat);
    expect(context?.continuation?.message).toContain('Ann stepped in and talked with you above');
    expect(context?.continuation?.message).toContain('Use the existing table, not a new one.');
    expect(context?.continuation?.freshSection).toContain('## A person stepped in');
    expect(await stepIns.get(created.id)).toMatchObject({
      outcome: 'carried_on',
      carryOnRecordId: RECORD,
      carryOnResumed: false,
    });
    const closed = s.updates.find((u) => 'trigger' in u.data);
    expect(closed?.data['trigger']).toMatchObject({ trigger: 'carry_on' });
  });

  it('a carry-on claim that cannot be read fails the run loudly', async () => {
    vi.spyOn(stepIns, 'claimCarriedOn').mockRejectedValue(new Error('db down'));
    const s: Stub = { updates: [] };
    await expect(executorOver(publisher, stubPrisma(s)).execute(input())).rejects.toThrow(
      'db down',
    );
    expect(agent.contexts).toHaveLength(0);
    expect(s.updates.some((u) => u.data['status'] === 'failed')).toBe(true);
  });

  it('an interrupted run, then the park’s re-run of the slot: the successor stops and takes the row', async () => {
    const stepInId = await pendingStepIn();
    agent.run = () => Promise.reject(new WorkerInterruptedError());
    await expect(
      executorOver(publisher, stubPrisma({ updates: [] })).execute(input()),
    ).rejects.toBeInstanceOf(WorkerInterruptedError);
    const SUCCESSOR = 'b0000000-0000-4000-8000-0000000000b2';
    agent.run = (context) => {
      // The re-run's watch reads the request still on the slot at its first poll.
      expect(context.intervention?.stepIn()?.stepInId).toBe(stepInId);
      return Promise.resolve(steppedIn(stepInId));
    };
    await executorOver(publisher, stubPrisma({ updates: [] })).execute(
      input({ recordId: SUCCESSOR }),
    );
    expect(await stepIns.get(stepInId)).toMatchObject({
      outcome: 'stopped',
      activityRecordId: SUCCESSOR,
    });
  });
});
