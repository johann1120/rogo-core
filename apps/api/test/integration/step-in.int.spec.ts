import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { getCrStateReader } from '../../src/change-requests/core/ports/CrStateReader.port.js';
import { requireCrInput } from '../../src/change-requests/core/state/control-inputs.js';
import {
  controlPark,
  installProjectedInputUpdates,
  projectControlState,
  TEST_STATE_STEP,
} from '../_helpers/cr-state-controls.js';
// A person stepping into a running headless step, through the routes
// (_plans/mvp-rework/04-join-any-session.md, "API"), on the integration harness with the step-in
// fakes: the request's 202 and every refusal, one open steer per change request, withdraw, the
// carry-on refused until the workflow names the step-in, then the row written before the signal,
// a retry that re-sends, two carry-ons at once, a request that finds the run ended, a person's
// Resume of a stepped-in change request as their carry-on (and a System's never), and the ends
// consumer.

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEED_AGENTS, SEED_MODEL_ENTRIES, seedAgentFields } from '../../prisma/seed-agents.js';
import { ConversationToolsetsService } from '../../src/agent-execution/core/conversations/toolsets.js';
import { stepSessionKey } from '../../src/agent-execution/core/domain/session-key.js';
import { FakeConversationStore } from '../../src/agent-execution/core/ports/__fakes__/FakeConversationStore.js';
import { InMemorySessionLeaseStore } from '../../src/agent-execution/core/ports/__fakes__/InMemorySessionLeaseStore.js';
import { getAgentSessionLog } from '../../src/agent-execution/core/ports/AgentSessionLog.port.js';
import { getConversationAccess } from '../../src/agent-execution/core/ports/ConversationAccess.port.js';
import { registerConversationPurpose } from '../../src/agent-execution/core/ports/ConversationPurposes.port.js';
import { registerConversationToolsets } from '../../src/agent-execution/core/ports/ConversationToolsets.port.js';
import { InMemoryHostedSessionStore } from '../../src/agent-execution/infrastructure/agents/sessions/InMemoryHostedSessionStore.js';
import type { CrStatus } from '../../src/change-requests/core/domain/workflow.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getRecordPlacement } from '../../src/change-requests/core/ports/RecordPlacement.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import {
  getRunInterventions,
  registerRunInterventions,
  resetRunInterventions,
} from '../../src/change-requests/core/ports/RunInterventions.port.js';
import {
  getStepIns,
  registerStepIns,
  resetStepIns,
} from '../../src/change-requests/core/ports/StepIns.port.js';
import type { ChatSlots } from '../../src/change-requests/core/step-in/chat-common.js';
import { headlessRunConversationId } from '../../src/change-requests/core/step-in/headless-run.js';
import {
  RUN_COPY_OPENING,
  RunCopyChat,
  runCopySessionKey,
} from '../../src/change-requests/core/step-in/RunCopyChat.js';
import {
  registerStepInService,
  resetStepInService,
  StepInService,
} from '../../src/change-requests/core/step-in/StepInService.js';
import { assertControllable } from '../../src/change-requests/features/control.js';
import { StepInEndsConsumer } from '../../src/change-requests/infrastructure/events/StepInEndsConsumer.js';
import { getLogger } from '../../src/logger.js';
import { SESSION_MAX_TURNS } from '../../src/platform/core/domain/settings/sessions.js';
import type { Agent } from '../../src/shared/core/domain/types.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { mapAgent } from '../../src/shared/infrastructure/data/prisma/mappers.js';
import { RecordingSessionHost } from '../_helpers/cr-intake-harness.js';
import { closeEditors, editorOf } from '../_helpers/editor-session.js';
import { placeFixtureAttempts } from '../_helpers/projected-cr-fixture.js';
import { TestRunInterventions } from '../_helpers/store-interventions.js';
import { TestStepIns } from '../_helpers/store-records.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const ANN = { 'x-test-user': 'ann' };
const BO = { 'x-test-user': 'bo' };
const SLOT = 'design--solution_architect/cycle-1';

let harness: TestHarness;
let stepIns: TestStepIns;
let interventions: TestRunInterventions;
let service: StepInService;

async function startedCr(status: CrStatus = 'design'): Promise<string> {
  const created = await request(harness.app).post('/api/dev/change-requests').set(ANN).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'Step into me',
    requirements: 'r',
  });
  expect(created.status).toBe(201);
  const id = created.body.data.id as string;
  const started = await request(harness.app).post(`/api/change-requests/${id}/start`).set(ANN);
  expect(started.status).toBe(202);
  await projectControlState(
    harness.store,
    id,
    status === 'blocked' ? controlPark('error', 'blocked') : null,
  );
  setStatus(id, status);
  return id;
}

function setStatus(id: string, status: CrStatus): void {
  const cr = harness.store.changeRequests.get(id);
  if (cr) harness.store.changeRequests.set(id, { ...cr, status });
}

// A running record of the step, as the executor writes it.
function runningRecord(
  crId: string,
  over: { status?: string; mode?: string; harness?: string; panel?: unknown } = {},
): string {
  const id = randomUUID();
  const now = new Date();
  harness.store.activityRecords.set(id, {
    id,
    changeRequestId: crId,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: over.status ?? 'in_progress',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: {
      activityType: 'solution_architect',
      stepKey: SLOT,
      execution: { mode: over.mode ?? 'headless', harness: over.harness ?? 'claude_code' },
      ...(over.panel !== undefined && { panel: over.panel }),
    },
    outputData: null,
    errorMessage: null,
    correlationId: 'corr-1',
    deliveredSha: null,
    startedAt: now,
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  });
  return id;
}

// What the running workflow says it is parked on.
async function parkedOn(crId: string, stepInId: string | null): Promise<void> {
  await projectControlState(
    harness.store,
    crId,
    stepInId === null ? null : controlPark('stepped_in', stepInId),
  );
}

async function stepIn(crId: string, recordId: string, who = ANN) {
  return request(harness.app)
    .post(`/api/change-requests/${crId}/step-ins`)
    .set(who)
    .send({ activityRecordId: recordId, mode: 'steer' });
}

// The run stopped for the step-in, as the executor records it.
async function stopped(stepInId: string): Promise<void> {
  await getStepIns().transition(stepInId, ['pending'], 'stopped', { stoppedAt: new Date() });
}

beforeEach(() => {
  harness = buildTestApp();
  installProjectedInputUpdates(harness.store);
  stepIns = new TestStepIns(harness.store);
  interventions = new TestRunInterventions(harness.store);
  registerStepIns(stepIns);
  registerRunInterventions(interventions);
  service = new StepInService({
    stepIns: getStepIns,
    interventions: getRunInterventions,
    records: getActivityRecordRepository,
    states: getCrStateReader,
    input: requireCrInput,
    assertCanAct: assertControllable,
    logger: getLogger(),
  });
  registerStepInService(service);
});

afterEach(async () => {
  await closeEditors();
  resetStepInService();
  resetStepIns();
  resetRunInterventions();
  resetAllPorts();
});

// The ends consumer told the change request moved.
function movedBy(crId: string): (from: string, to: string) => Promise<void> {
  const consumer = new StepInEndsConsumer(() => service);
  return (from, to) =>
    consumer.consume({
      type: 'cr.state.changed',
      correlationId: 'c',
      changeRequestId: crId,
      occurredAt: new Date().toISOString(),
      data: { fromStatus: from, toStatus: to },
    });
}

describe('step-in routes', () => {
  it('202: a pending row, the slot’s request for the worker, the run’s conversation', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    const res = await stepIn(crId, recordId);
    expect(res.status).toBe(202);
    const { stepInId, conversationId } = res.body.data as {
      stepInId: string;
      conversationId: string;
    };
    expect(conversationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await stepIns.get(stepInId)).toMatchObject({
      outcome: 'pending',
      requestedBy: 'ann',
      stepKey: SLOT,
      activityRecordId: recordId,
      conversationId,
    });
    expect(await interventions.pending(crId, SLOT)).toMatchObject({ stepInId, by: 'ann' });

    const list = await request(harness.app).get(`/api/change-requests/${crId}/step-ins`).set(ANN);
    expect(list.body.data.map((s: { id: string }) => s.id)).toEqual([stepInId]);
    const mine = await request(harness.app).get('/api/step-ins?open=true&mine=true').set(ANN);
    expect(mine.body.data).toHaveLength(1);
    const theirs = await request(harness.app).get('/api/step-ins?open=true&mine=true').set(BO);
    expect(theirs.body.data).toHaveLength(0);
  });

  // activity-data-model Phase 6: a restart closes and keeps the earlier run's `headless_run`
  // conversation; the next run's record at the same step and cycle is in a conversation of its own.
  it('a record of run 2 at the same step and cycle steps into its own conversation, not run 1’s', async () => {
    const crId = await startedCr();
    const restart = await getRedoRequests().create({
      changeRequestId: crId,
      stepIndex: 0,
      phaseId: null,
      stepKey: 'cr/design',
      label: 'Design',
      instructions: null,
      updateBase: false,
      replaces: {},
      requestedBy: 'ann',
    });
    const run2 = await getRecordPlacement().openRun({
      changeRequestId: crId,
      cause: { kind: 'restart', redoRequestId: restart.id },
      startedBy: 'ann',
    });
    expect(run2.number).toBe(2);
    const recordId = runningRecord(crId);
    const record = harness.store.activityRecords.get(recordId);
    if (record === undefined) throw new Error('expected the record');
    harness.store.activityRecords.set(recordId, { ...record, runId: run2.id });
    const stepId = SLOT.slice(0, SLOT.lastIndexOf('/cycle-'));
    const runOne = headlessRunConversationId(
      stepSessionKey({ changeRequestId: crId, stepId, cycle: 1 }),
    );

    const res = await stepIn(crId, recordId);
    expect(res.status, JSON.stringify(res.body)).toBe(202);
    const { conversationId } = res.body.data as { conversationId: string };
    expect(conversationId).toBe(
      headlessRunConversationId(
        stepSessionKey({ changeRequestId: crId, stepId, cycle: 1, run: 2 }),
      ),
    );
    expect(conversationId).not.toBe(runOne);
  });

  it('refuses what cannot be stepped into, each with its code', async () => {
    const crId = await startedCr();
    const cases: [string, number, string][] = [
      [runningRecord(crId, { status: 'success' }), 409, 'NOT_RUNNING'],
      [runningRecord(crId, { panel: { role: 'member', key: 'm1' } }), 409, 'PANEL_MEMBER'],
      [runningRecord(crId, { mode: 'auto_session' }), 422, 'NOT_HEADLESS'],
      [runningRecord(crId, { harness: 'grok' }), 422, 'NOT_RESUMABLE'],
      [randomUUID(), 404, 'NOT_FOUND'],
    ];
    for (const [recordId, status, code] of cases) {
      const res = await stepIn(crId, recordId);
      expect(res.status, code).toBe(status);
      expect(res.body.error?.code ?? res.body.code, code).toBe(code);
    }
    const copy = await request(harness.app)
      .post(`/api/change-requests/${crId}/step-ins`)
      .set(ANN)
      .send({ activityRecordId: runningRecord(crId), mode: 'copy' });
    expect(copy.status).toBe(422);
    expect(stepIns.rows.size).toBe(0);
  });

  it('one open steer per change request: a second person is refused, naming the first', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    expect((await stepIn(crId, recordId)).status).toBe(202);
    const second = await stepIn(crId, recordId, BO);
    expect(second.status).toBe(409);
    expect(JSON.stringify(second.body)).toContain('ALREADY_STEPPED_IN');
    expect(JSON.stringify(second.body)).toContain('ann has stepped in already');
  });

  it('503 and nothing recorded when the request cannot reach the run', async () => {
    const crId = await startedCr();
    interventions.failRequests = true;
    const res = await stepIn(crId, runningRecord(crId));
    expect(res.status).toBe(503);
    expect(stepIns.rows.size).toBe(0);
  });

  it('withdraw: a pending one goes, with its request; a stopped one is refused', async () => {
    const crId = await startedCr();
    const res = await stepIn(crId, runningRecord(crId));
    const { stepInId } = res.body.data as { stepInId: string };
    const withdrawn = await request(harness.app).delete(`/api/step-ins/${stepInId}`).set(ANN);
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data.outcome).toBe('withdrawn');
    expect(await interventions.pending(crId, SLOT)).toBeNull();

    const again = await stepIn(crId, runningRecord(crId));
    const second = (again.body.data as { stepInId: string }).stepInId;
    await stopped(second);
    const refused = await request(harness.app).delete(`/api/step-ins/${second}`).set(ANN);
    expect(refused.status).toBe(409);
  });

  it('carry-on uses the projected wait without a live status query', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    const query = vi
      .spyOn(getWorkflowEngine(), 'query')
      .mockRejectedValue(new Error('worker unavailable'));
    const res = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/carry-on`)
      .set(ANN)
      .send({ message: 'continue' });
    expect(res.status).toBe(202);
    expect(query).not.toHaveBeenCalled();
  });

  it('an unconfirmed carry-on keeps its durable source and retries the same input', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    harness.store.updateShouldFail = new Error('worker unavailable');
    await expect(
      service.carryOn(stepInId, { message: 'use the old table' }, 'ann'),
    ).rejects.toThrow('worker unavailable');
    expect((await stepIns.get(stepInId))?.outcome).toBe('carried_on');
    const pending = await getCrControlInputs().findBySource(crId, {
      kind: 'step_in',
      id: stepInId,
    });
    expect(pending?.disposition).toBe('pending');
    delete harness.store.updateShouldFail;
    const retried = await service.carryOn(
      stepInId,
      { message: 'a retry cannot overwrite it' },
      'bo',
    );
    expect(retried.carryOnMessage).toBe('use the old table');
    expect(retried.carriedOnBy).toBe('ann');
    expect(harness.store.sentUpdates[0]?.updateId).toBe(pending?.input.id);
  });

  it('an applied carry-on retries after the park retires without releasing the later park', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    await service.carryOn(stepInId, {}, 'ann');
    const source = await getCrControlInputs().findBySource(crId, { kind: 'step_in', id: stepInId });
    if (source?.receipt == null) throw new Error('carry-on did not reach typed input');
    await getCrControlInputs().record(crId, source.input.id, { ...source.receipt, applied: true });
    await projectControlState(harness.store, crId, controlPark('stepped_in', 'later-step-in'));
    await expect(service.carryOn(stepInId, {}, 'ann')).resolves.toMatchObject({
      outcome: 'carried_on',
    });
    expect(harness.store.sentUpdates).toHaveLength(1);
    expect((await getCrStateReader().read(crId))?.state.park?.sourceRef?.id).toBe('later-step-in');
  });

  it('carry on: 409 NOT_PARKED_YET until the workflow names it; then row, then signal', async () => {
    const crId = await startedCr();
    const res = await stepIn(crId, runningRecord(crId));
    const { stepInId } = res.body.data as { stepInId: string };
    await stopped(stepInId);
    // Stopped, but a gate round still runs: the workflow is not parked on it yet.
    await parkedOn(crId, null);
    const early = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/carry-on`)
      .set(ANN)
      .send({});
    expect(early.status).toBe(409);
    expect(JSON.stringify(early.body)).toContain('NOT_PARKED_YET');
    expect(harness.store.sentSignals).toEqual([]);

    await parkedOn(crId, stepInId);
    setStatus(crId, 'stepped_in');
    const carried = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/carry-on`)
      .set(ANN)
      .send({ message: 'Use the existing table.' });
    expect(carried.status).toBe(202);
    expect(carried.body.data).toMatchObject({
      outcome: 'carried_on',
      carryOnMessage: 'Use the existing table.',
      carriedOnBy: 'ann',
    });
    expect(harness.store.sentUpdates).toHaveLength(1);
    expect(harness.store.sentUpdates[0]).toMatchObject({
      workflowId: `cr-${crId}`,
      update: 'crInput',
      args: [
        {
          kind: 'carry_on',
          stepInId,
          source: { kind: 'step_in', id: stepInId },
          parkId: `park-${stepInId}`,
        },
      ],
    });
    expect(harness.store.sentSignals).toEqual([]);

    // A retry while the workflow still names it re-sends the signal; the row stays as written.
    const retry = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/carry-on`)
      .set(ANN)
      .send({});
    expect(retry.status).toBe(202);
    expect(retry.body.data.carryOnMessage).toBe('Use the existing table.');
    expect(harness.store.sentUpdates).toHaveLength(2);
  });

  it('on the record: cr.stepped_in requested, withdrawn; then requested and carried on once, a retry adding nothing', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    const first = (await stepIn(crId, recordId)).body.data as { stepInId: string };
    await request(harness.app).delete(`/api/step-ins/${first.stepInId}`).set(ANN);
    const second = (await stepIn(crId, recordId)).body.data as { stepInId: string };
    await stopped(second.stepInId);
    await parkedOn(crId, second.stepInId);
    setStatus(crId, 'stepped_in');
    for (let i = 0; i < 2; i += 1) {
      await request(harness.app)
        .post(`/api/step-ins/${second.stepInId}/carry-on`)
        .set(ANN)
        .send({});
    }

    const facts = harness.audit.events.filter((e) => e.type === 'cr.stepped_in');
    expect(facts.map((e) => [e.payload.event, e.payload.stepInId])).toEqual([
      ['requested', first.stepInId],
      ['withdrawn', first.stepInId],
      ['requested', second.stepInId],
      ['carried_on', second.stepInId],
    ]);
    expect(facts[0]).toMatchObject({
      subject: {
        changeRequestId: crId,
        activityRecordId: recordId,
        activityType: 'solution_architect',
      },
      payload: { mode: 'steer', by: 'ann', activityRecordId: recordId },
    });
  });

  it('a pending or withdrawn step-in cannot be carried on', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await parkedOn(crId, stepInId);
    const res = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/carry-on`)
      .set(ANN)
      .send({});
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('NOT_STOPPED');
  });

  it('two carry-ons at once: one row write, the signal re-sent harmlessly', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    setStatus(crId, 'stepped_in');
    const [a, b] = await Promise.all([
      request(harness.app)
        .post(`/api/step-ins/${stepInId}/carry-on`)
        .set(ANN)
        .send({ message: 'a' }),
      request(harness.app)
        .post(`/api/step-ins/${stepInId}/carry-on`)
        .set(ANN)
        .send({ message: 'b' }),
    ]);
    expect([a.status, b.status]).toEqual([202, 202]);
    const row = await stepIns.get(stepInId);
    expect(['a', 'b']).toContain(row?.carryOnMessage);
    expect(harness.store.sentUpdates.every((s) => s.update === 'crInput')).toBe(true);
  });

  it('a request that finds the run ended after writing the slot withdraws it', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    // The run ends while the request is written.
    const original = interventions.request.bind(interventions);
    interventions.request = async (...args) => {
      await original(...args);
      const record = harness.store.activityRecords.get(recordId);
      if (record) harness.store.activityRecords.set(recordId, { ...record, status: 'success' });
    };
    const res = await stepIn(crId, recordId);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('NOT_RUNNING');
    expect([...stepIns.rows.values()].map((r) => r.outcome)).toEqual(['withdrawn']);
    expect(await interventions.pending(crId, SLOT)).toBeNull();
  });

  it('a person’s Resume of a stepped-in change request is their carry-on; sendControlSignal is not', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    setStatus(crId, 'stepped_in');
    const res = await request(harness.app).post(`/api/change-requests/${crId}/resume`).set(ANN);
    expect(res.status).toBe(202);
    expect(res.body.data).toEqual({ workflowId: `cr-${crId}`, signal: 'carryOn' });
    expect(harness.store.sentUpdates).toHaveLength(1);
    expect(harness.store.sentUpdates[0]).toMatchObject({
      workflowId: `cr-${crId}`,
      update: 'crInput',
      args: [
        {
          kind: 'carry_on',
          stepInId,
          source: { kind: 'step_in', id: stepInId },
          parkId: `park-${stepInId}`,
        },
      ],
    });
    expect(harness.store.sentSignals).toEqual([]);
    // A Resume of a change request parked on no step-in is a Resume as ever.
    const other = await startedCr('blocked');
    await projectControlState(harness.store, other, controlPark('error', 'blocked'));
    const plain = await request(harness.app).post(`/api/change-requests/${other}/resume`).set(ANN);
    expect(plain.body.data).toEqual({ workflowId: `cr-${other}`, signal: 'resume' });
  });

  it('the ends consumer: a redo supersedes a stopped step-in and clears the slot', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    await interventions.pushNote(crId, SLOT, { text: 'n', by: 'ann', at: 't' });
    const moved = movedBy(crId);
    // A pause keeps it.
    await moved('stepped_in', 'paused');
    expect((await stepIns.get(stepInId))?.outcome).toBe('stopped');
    // A redo moves it to an earlier status: superseded, and the slot cleared.
    await projectControlState(harness.store, crId);
    await moved('paused', 'design');
    expect((await stepIns.get(stepInId))?.outcome).toBe('superseded');
    expect(interventions.notes.size).toBe(0);
  });

  it('the ends consumer: a carried-on step-in no run claimed is superseded once its step passed', async () => {
    const crId = await startedCr();
    const { stepInId } = (await stepIn(crId, runningRecord(crId))).body.data as {
      stepInId: string;
    };
    await stopped(stepInId);
    await parkedOn(crId, stepInId);
    await stepIns.transition(stepInId, ['stopped'], 'carried_on');
    const moved = movedBy(crId);
    // The carry-on itself: stepped_in back to the gate's status. Nothing ends.
    await moved('stepped_in', 'design_review');
    expect((await stepIns.get(stepInId))?.outcome).toBe('carried_on');
    // The gate passed without a run of the slot.
    await projectControlState(harness.store, crId);
    await moved('design_review', 'planning');
    expect((await stepIns.get(stepInId))?.outcome).toBe('superseded');
  });

  it('keeps a stopped exact owner before its park is written, including the blocked handoff checkpoint', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    const { stepInId } = (await stepIn(crId, recordId)).body.data as { stepInId: string };
    await stopped(stepInId);
    const state = await projectControlState(harness.store, crId);
    const step = new Map(Object.entries(state.steps)).get(TEST_STATE_STEP);
    if (step === undefined) throw new Error('missing current step fixture');
    step.status = 'blocked';
    placeFixtureAttempts(harness.store, state, [
      { key: TEST_STATE_STEP, recordId, cycle: state.position.cycle },
    ]);
    state.seq += 1;
    await getCrStateProjection().project(state, 'stopped-before-park');
    await movedBy(crId)('requirements', 'design');
    expect((await stepIns.get(stepInId))?.outcome).toBe('stopped');
    await parkedOn(crId, stepInId);
    // An older terminal event cannot end the currently parked session either.
    await movedBy(crId)('design', 'failed');
    expect((await stepIns.get(stepInId))?.outcome).toBe('stopped');
  });

  it('keeps an unclaimed carry-on through release and a later cycle of the same owning gate', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    const { stepInId } = (await stepIn(crId, recordId)).body.data as { stepInId: string };
    await stopped(stepInId);
    await stepIns.transition(stepInId, ['stopped'], 'carried_on');
    const state = await projectControlState(harness.store, crId);
    const step = new Map(Object.entries(state.steps)).get(TEST_STATE_STEP);
    if (step === undefined) throw new Error('missing current step fixture');
    placeFixtureAttempts(harness.store, state, [
      { key: TEST_STATE_STEP, recordId, cycle: state.position.cycle },
    ]);
    step.status = 'blocked';
    state.seq += 1;
    await getCrStateProjection().project(state, 'carry-on-release');
    await movedBy(crId)('stepped_in', 'design');
    expect((await stepIns.get(stepInId))?.outcome).toBe('carried_on');
    step.status = 'running';
    step.cycle = 2;
    state.position.cycle = 2;
    state.seq += 1;
    await getCrStateProjection().project(state, 'carry-on-next-cycle');
    await movedBy(crId)('design', 'design');
    expect((await stepIns.get(stepInId))?.outcome).toBe('carried_on');
    expect(
      await stepIns.claimCarriedOn(crId, 'design--solution_architect', randomUUID()),
    ).toMatchObject({
      id: stepInId,
      outcome: 'carried_on',
    });
  });

  it('a session steps in, withdraws, and carries a stopped step on for the person', async () => {
    const crId = await startedCr();
    const activityRecordId = runningRecord(crId);
    const editor = await editorOf(harness, 'ann');
    const run = { changeRequestId: crId, activityRecordId };
    expect(await editor.ok('step_in_offer', run)).toMatchObject({ stepIn: true });
    const first = await editor.ok('step_in_open', { ...run, mode: 'steer' });
    await editor.ok('step_in_delete', { stepInId: first['stepInId'] });
    expect(await editor.ok('step_ins_list', {})).toEqual({ stepIns: [] });
    const { stepInId } = await editor.ok('step_in_open', { ...run, mode: 'steer' });
    await stopped(String(stepInId));
    await parkedOn(crId, String(stepInId));
    setStatus(crId, 'stepped_in');
    await editor.ok('step_in_carry_on', { stepInId, message: 'Use the existing table.' });
    expect(await stepIns.get(String(stepInId))).toMatchObject({
      outcome: 'carried_on',
      carryOnMessage: 'Use the existing table.',
      carriedOnBy: 'ann',
    });
    expect((await editor.ok('step_ins_list', { changeRequestId: crId }))['stepIns']).toHaveLength(
      2,
    );
  });

  it('a System cannot step in', async () => {
    const crId = await startedCr();
    const res = await request(harness.app)
      .post(`/api/change-requests/${crId}/step-ins`)
      .set({ 'x-test-user': 'system-client@clients' })
      .send({ activityRecordId: runningRecord(crId), mode: 'steer' });
    expect([401, 403]).toContain(res.status);
    expect(stepIns.rows.size).toBe(0);
  });
});

// A seeded agent row, as the agents' store hands it out.
function seededAgent(id: string): Agent {
  const seed = SEED_AGENTS.find((a) => a.id === id);
  if (seed === undefined) throw new Error(`no seeded agent ${id}`);
  const at = new Date('2026-10-19T00:00:00.000Z');
  return mapAgent({
    id: seed.id,
    description: seed.description,
    type: seed.type,
    family: seed.family,
    ...seedAgentFields(seed),
    modelEntryId: seed.modelEntryId,
    modelEntry: SEED_MODEL_ENTRIES.find((e) => e.id === seed.modelEntryId) ?? null,
    configuration: seed.configuration,
    isActive: true,
    createdAt: at,
    updatedAt: at,
  });
}

async function askCopy(crId: string, recordId: string) {
  return request(harness.app)
    .post(`/api/change-requests/${crId}/step-ins`)
    .set(ANN)
    .send({ activityRecordId: recordId, mode: 'copy' });
}

// Ask a copy (step 9): a fork of the run's session in its own `run_copy` conversation, opened at
// once; notes from it to the run while it runs; the person's close.
describe('ask a copy, and its notes', () => {
  // Claude Code on the subscription, headless — a harness that forks.
  const AGENT_ID = '00000000-0000-4000-8000-000000000048';
  let host: RecordingSessionHost;
  let conversations: FakeConversationStore;
  let anchors: InMemoryHostedSessionStore;
  let leases: InMemorySessionLeaseStore;
  let free: number;
  let copyChat: RunCopyChat;
  const released: string[] = [];

  // The slots of the subscription: `free` of them; each taken one is released by its holder.
  const slots: ChatSlots = {
    take: (_harness, holder) => {
      if (free === 0) return Promise.resolve(null);
      free -= 1;
      return Promise.resolve(() => {
        free += 1;
        released.push(holder);
        return Promise.resolve();
      });
    },
  };

  // The run's anchor under its step key, as the worker's driver leaves it while it runs.
  async function anchorRun(crId: string): Promise<string> {
    const key = stepSessionKey({
      changeRequestId: crId,
      stepId: 'design--solution_architect',
      cycle: 1,
    });
    const lease = await leases.acquire(key, 'worker:box:boot:1', 60_000);
    if (lease === null) throw new Error('no lease');
    await anchors.writeAnchor(key, lease.epoch, {
      status: 'live',
      providerSessionId: 'run-session-1',
      driver: 'worker',
      tuple: {
        agentId: AGENT_ID,
        harness: 'claude_code',
        model: 'claude-sonnet-5-5',
        cwd: '/worktrees/cr',
        lookOnly: false,
      },
    });
    return key;
  }

  beforeEach(() => {
    host = new RecordingSessionHost();
    conversations = new FakeConversationStore();
    leases = new InMemorySessionLeaseStore();
    anchors = new InMemoryHostedSessionStore(() => leases);
    free = 1;
    released.length = 0;
    const copy = new RunCopyChat({
      host: () => host,
      conversations: () => conversations,
      anchors: () => anchors,
      agentOf: (id) => Promise.resolve(id === AGENT_ID ? seededAgent(id) : null),
      slots: () => slots,
      newId: () => randomUUID(),
      logger: getLogger(),
    });
    copyChat = copy;
    service = new StepInService({
      stepIns: getStepIns,
      interventions: getRunInterventions,
      records: getActivityRecordRepository,
      states: getCrStateReader,
      input: requireCrInput,
      assertCanAct: assertControllable,
      copy: () => copy,
      copyOffered: (h) => RunCopyChat.offered(h),
      logger: getLogger(),
    });
    registerStepInService(service);
  });

  it('202: an open copy row, its own conversation, a fork of the run’s key opened at once on read-only tools', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    const runKey = await anchorRun(crId);

    const res = await askCopy(crId, recordId);

    expect(res.status).toBe(202);
    const { stepInId, conversationId } = res.body.data as {
      stepInId: string;
      conversationId: string;
    };
    expect(await stepIns.get(stepInId)).toMatchObject({
      mode: 'copy',
      outcome: 'open',
      requestedBy: 'ann',
      conversationId,
      anchor: { key: runKey, providerSessionId: 'run-session-1', harness: 'claude_code' },
    });
    expect(await conversations.get(conversationId)).toMatchObject({
      purpose: 'run_copy',
      openedBy: 'ann',
      sessionKey: runCopySessionKey(conversationId),
      ref: { changeRequestId: crId, activityRecordId: recordId, stepInId, runKey },
    });
    expect(host.opened).toHaveLength(1);
    expect(host.opened[0]).toMatchObject({
      key: runCopySessionKey(conversationId),
      harness: 'claude_code',
      fork: { from: runKey },
      agentId: AGENT_ID,
      params: {
        cwd: '/worktrees/cr',
        model: 'claude-sonnet-5-5',
        initialPrompt: RUN_COPY_OPENING,
        tools: ['Read', 'Grep', 'Glob'],
        // `sessions.maxTurns`' default (agent-run-caps-as-settings 2.4): the copy had none before.
        maxTurns: 1000,
      },
    });
    // The run is untouched: no step-in request on its slot.
    expect(await interventions.pending(crId, SLOT)).toBeNull();
    // A copy is no steer: a steer may still be asked beside it.
    expect((await stepIn(crId, recordId)).status).toBe(202);
  });

  it('caps the copy at sessions.maxTurns set for the run conversation’s customer', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    const runKey = await anchorRun(crId);
    const customer = '00000000-0000-4000-8000-0000000000c1';
    await conversations.create({
      id: headlessRunConversationId(runKey) ?? '',
      purpose: 'headless_run',
      type: 'activity_record',
      ref: { changeRequestId: crId, activityRecordId: recordId },
      customerId: customer,
      openedBy: null,
      activityType: 'solution_architect',
      agentId: AGENT_ID,
      sessionKey: runKey,
    });
    await harness.settings.override(SESSION_MAX_TURNS, 17, { level: 'customer', id: customer });
    expect((await askCopy(crId, recordId)).status).toBe(202);
    expect(host.opened[0]?.params.maxTurns).toBe(17);
  });

  it('refused with nothing recorded: a harness that does not fork, a run with no session yet, no free slot', async () => {
    const crId = await startedCr();
    const dsh = await askCopy(crId, runningRecord(crId, { harness: 'dsh' }));
    expect([dsh.status, dsh.body.error?.code]).toEqual([422, 'NO_FORK']);

    const notYet = await askCopy(crId, runningRecord(crId));
    expect([notYet.status, notYet.body.error?.code]).toEqual([409, 'NOT_STARTED']);

    await anchorRun(crId);
    free = 0;
    const noSlot = await askCopy(crId, runningRecord(crId));
    expect([noSlot.status, noSlot.body.error?.code]).toEqual([409, 'NO_SLOT']);

    expect(stepIns.rows.size).toBe(0);
    expect(host.opened).toHaveLength(0);
    // The one conversation a refused open made is closed, not left open.
    expect([...conversations.rows.values()].every((c) => c.state === 'closed')).toBe(true);
  });

  it('a note goes on the run’s slot while it runs; RUN_ENDED once it has ended; never from a steer', async () => {
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    await anchorRun(crId);
    const { stepInId } = (await askCopy(crId, recordId)).body.data as { stepInId: string };

    const sent = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/notes`)
      .set(ANN)
      .send({ text: 'The table already exists: use it.' });
    expect(sent.status).toBe(202);
    expect(interventions.notes.get(`${crId}:${SLOT}`)).toEqual([
      expect.objectContaining({ text: 'The table already exists: use it.', by: 'ann' }),
    ]);

    const record = harness.store.activityRecords.get(recordId);
    if (record) harness.store.activityRecords.set(recordId, { ...record, status: 'success' });
    const late = await request(harness.app)
      .post(`/api/step-ins/${stepInId}/notes`)
      .set(ANN)
      .send({ text: 'and another' });
    expect([late.status, late.body.error?.code]).toEqual([409, 'RUN_ENDED']);

    const steer = (await stepIn(crId, runningRecord(crId))).body.data as { stepInId: string };
    const fromSteer = await request(harness.app)
      .post(`/api/step-ins/${steer.stepInId}/notes`)
      .set(ANN)
      .send({ text: 'x' });
    expect([fromSteer.status, fromSteer.body.error?.code]).toEqual([409, 'NOT_OPEN']);
  });

  // 11 R5.4: the copy's open mounts the `run_copy` purpose's toolsets for the person who asked for it
  // (no redo preview: a copy never redoes); the case above, with no mount registered, is today's.
  it('mounts the copy’s Rogo toolsets for the person who asked for it', async () => {
    registerConversationPurpose(copyChat.purpose());
    registerConversationToolsets(
      new ConversationToolsetsService({
        access: getConversationAccess,
        log: getAgentSessionLog,
      }),
    );
    const crId = await startedCr();
    const recordId = runningRecord(crId);
    await anchorRun(crId);
    expect((await askCopy(crId, recordId)).status).toBe(202);
    const { params } = host.opened[0] ?? {};
    expect(params?.toolsets?.map((server) => server.serverName)).toEqual(
      expect.arrayContaining(['rogo-cr', 'rogo-ops']),
    );
    expect(params?.allowedTools).toEqual(
      expect.arrayContaining([
        'Read',
        'Grep',
        'Glob',
        'mcp__rogo-cr__explain_cr',
        'mcp__rogo-work__explain_work_item',
      ]),
    );
  });

  it('a session asks a copy, sends its note to the run, and closes it', async () => {
    const crId = await startedCr();
    const activityRecordId = runningRecord(crId);
    await anchorRun(crId);
    const editor = await editorOf(harness, 'ann');
    const { stepInId } = await editor.ok('step_in_open', {
      changeRequestId: crId,
      activityRecordId,
      mode: 'copy',
    });
    await editor.ok('step_in_note', { stepInId, text: 'The table exists.' });
    expect(interventions.notes.get(`${crId}:${SLOT}`)).toMatchObject([
      { text: 'The table exists.', by: 'ann' },
    ]);
    await editor.ok('step_in_close', { stepInId });
    expect(await stepIns.get(String(stepInId))).toMatchObject({ outcome: 'closed' });
  });

  it('close: the copy’s row closed, its session closed and its slot released; a second close is harmless', async () => {
    const crId = await startedCr();
    await anchorRun(crId);
    const { stepInId, conversationId } = (await askCopy(crId, runningRecord(crId))).body.data as {
      stepInId: string;
      conversationId: string;
    };

    const res = await request(harness.app).post(`/api/step-ins/${stepInId}/close`).set(ANN);

    expect(res.status).toBe(200);
    expect(res.body.data.outcome).toBe('closed');
    expect(host.closed).toEqual([runCopySessionKey(conversationId)]);
    expect((await conversations.get(conversationId))?.state).toBe('closed');
    expect(released).toEqual([`run-copy:${conversationId}`]);
    const again = await request(harness.app).post(`/api/step-ins/${stepInId}/close`).set(ANN);
    expect(again.status).toBe(200);
    expect(host.closed).toHaveLength(1);
  });

  it('the offer: step in and talk on Claude Code, and a copy; no copy on dsh; nothing on a panel member', async () => {
    const crId = await startedCr();
    const offer = (recordId: string) =>
      request(harness.app).get(`/api/change-requests/${crId}/step-ins/offer/${recordId}`).set(ANN);
    const claude = (await offer(runningRecord(crId))).body.data as { conversationId: string };
    expect(claude).toEqual({
      stepIn: true,
      chat: true,
      copy: true,
      reason: null,
      // The run's thread to watch: the step's session key's conversation.
      conversationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    // A run that is not headless keeps no thread.
    expect((await offer(runningRecord(crId, { mode: 'auto_session' }))).body.data).toMatchObject({
      stepIn: false,
      conversationId: null,
    });
    expect((await offer(runningRecord(crId, { harness: 'dsh' }))).body.data).toMatchObject({
      stepIn: true,
      chat: true,
      copy: false,
    });
    // Codex: stepped into and carried on, but no chat until a read-only copy is proven (step 8).
    expect((await offer(runningRecord(crId, { harness: 'codex' }))).body.data).toMatchObject({
      stepIn: true,
      chat: false,
      copy: false,
    });
    expect(
      (await offer(runningRecord(crId, { panel: { role: 'member', key: 'm1' } }))).body.data,
    ).toMatchObject({
      stepIn: false,
      copy: false,
      reason: 'A panel member cannot be stepped into',
    });
    // A stopped run is no longer offered a step-in, but says whether it can be talked to.
    expect((await offer(runningRecord(crId, { status: 'stepped_in' }))).body.data).toMatchObject({
      stepIn: false,
      chat: true,
      reason: 'The run is not running',
    });
  });
});
