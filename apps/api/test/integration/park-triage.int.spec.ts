import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
// Park triage, advisory (_plans/jev/jev-pilots-implementation.md 4.2–4.4, 4.7), on the harness's
// fakes with a fake decision model wired in: a park, put in place the workflow's way (its status
// change, then its `cr.blocked` with a workflow event id), writes its row and bumps the CR; the
// suggestion route answers for the current park only, and refuses Systems; each control route
// labels a person's action at a park and nothing else — a pause's Resume, a System, the frozen
// operator, an action at a park never triaged (the merge-and-resume route's Resume after a merge
// conflict); a person acting while the model answers finds the row; both outcome labels.

import type { ParkSuggestion } from '@rogo/api-schemas';
import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { configureDecide } from '../../src/change-requests/core/decide/decide.js';
import { ParkOutcomes } from '../../src/change-requests/core/decide/park-triage/outcomes.js';
import { ParkTriage } from '../../src/change-requests/core/decide/park-triage/ParkTriage.js';
import {
  FakeDecisionModel,
  type ScriptedDecision,
} from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  type DecisionModelReply,
  type DecisionModelRequest,
  registerDecisionModel,
} from '../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import type { ChoiceQuestion } from '../../src/change-requests/core/decide/types.js';
import type {
  CrStatus,
  WorkflowEventType,
} from '../../src/change-requests/core/domain/workflow.js';
import { sendControlSignal } from '../../src/change-requests/features/control.js';
import { registerModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import { NullDecisionModel } from '../../src/models/infrastructure/providers/NullDecisionModel.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { parkedMergeConflict } from '../_helpers/base-conflicts.js';
import { currentRunId, finishStepsBefore } from '../_helpers/redo.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON_SUB = 'ada@example.com';
const PERSON = { 'x-test-user': PERSON_SUB };
const SYSTEM_NAME = 'Triage bot';
const SYSTEM = { 'x-test-user': 'triage-client@clients' };
const UNKNOWN_CR = '00000000-0000-4000-8000-0000000000ff';
const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const logger = pino({ level: 'silent' });

let clock = 0;
function tick(): Date {
  clock += 1000;
  return new Date(clock);
}

let seq = 0;
function event(
  h: TestHarness,
  crId: string,
  eventType: WorkflowEventType,
  eventData: Record<string, unknown>,
  eventId?: string,
): EventLogRow {
  seq += 1;
  const at = tick();
  const row: EventLogRow = {
    id: `row-${String(seq)}`,
    ...(eventId !== undefined && { eventId }),
    eventType,
    changeRequestId: crId,
    correlationId: 'corr-1',
    occurredAt: at,
    entityType: 'change_request',
    entityId: crId,
    eventData,
    createdAt: at,
  };
  h.store.eventLog.push(row);
  installStoredCrFixture(h.store, crId);
  return row;
}

// A started change request at `status`, its running workflow answering with the hash its row
// records (and `parkedGate` when given).
async function crAt(h: TestHarness, status: CrStatus): Promise<string> {
  const res = await request(h.app).post('/api/dev/change-requests').set(PERSON).send({
    repositoryId: TEST_IDS.repositoryId,
    title: 'Pay by card',
    requirements: '# Pay by card\n',
  });
  expect(res.status).toBe(201);
  const id = res.body.data.id as string;
  expect((await request(h.app).post(`/api/change-requests/${id}/start`).set(PERSON)).status).toBe(
    202,
  );
  setStatus(h, id, status);
  live(h, id, null);
  return id;
}

function setStatus(h: TestHarness, id: string, status: CrStatus): void {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  h.store.changeRequests.set(id, { ...cr, status });
  installStoredCrFixture(h.store, id);
}

function live(h: TestHarness, id: string, parkedGate: unknown): void {
  h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
    status: h.store.changeRequests.get(id)?.status,
    definitionHash: h.store.crDefinitions.get(id)?.hash ?? null,
    parkedGate,
  });
}

// release_planner's own step failed: an error park at the CR's step 7.
const PLANNER_FAILED: Readonly<Record<string, unknown>> = {
  stepIndex: 7,
  activityType: 'release_planner',
  reason: 'release_planner hit maxTurns before calling submit_release_plan',
};

// The workflow's `park`: the status write first, then `cr.blocked` with its event id.
function park(
  h: TestHarness,
  id: string,
  eventId: string,
  data: Readonly<Record<string, unknown>> = PLANNER_FAILED,
): EventLogRow {
  const from = h.store.changeRequests.get(id)?.status;
  setStatus(h, id, 'blocked');
  event(h, id, 'cr.state.changed', { fromStatus: from, toStatus: 'blocked' });
  return event(h, id, 'cr.blocked', { blockKind: 'error', ...data }, eventId);
}

// The workflow's Resume, as its `park` writes it.
function resumed(h: TestHarness, id: string, to: CrStatus = 'planning'): void {
  setStatus(h, id, to);
  event(h, id, 'cr.state.changed', {
    fromStatus: 'blocked',
    toStatus: to,
    reason: 'resume from block',
  });
}

type Answering = (request: DecisionModelRequest) => Promise<DecisionModelReply>;

// An answer whose `next_action` puts `p` on `key`.
function answering(key: string, p: number): Answering {
  return async (req) => {
    const base = await new FakeDecisionModel().decide(req);
    if (!base.ok) return base;
    const question = req.questions.find((q) => q.id === 'next_action') as ChoiceQuestion;
    const rest = question.options.filter((o) => o.key !== key);
    const probabilities = Object.fromEntries([
      [key, p],
      ...rest.map((o) => [o.key, (1 - p) / rest.length]),
    ]);
    return {
      ...base,
      answers: {
        ...base.answers,
        next_action: { kind: 'choice', choice: key, probabilities, confidence: 0.9 },
      },
    };
  };
}

// A reply that settles only when the spec says so.
function held(then: Answering): { reply: ScriptedDecision; release: () => void } {
  const opened: (() => void)[] = [];
  const gate = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    reply: async (req) => {
      await gate;
      return await then(req);
    },
    release: () => {
      for (const open of opened) open();
    },
  };
}

const suggestion = async (h: TestHarness, id: string, who = PERSON) =>
  request(h.app).get(`/api/change-requests/${id}/park-suggestion`).set(who);

describe('park triage (jev Phase 4)', () => {
  let h: TestHarness;
  let model: FakeDecisionModel;
  let triage: ParkTriage;
  let outcomes: ParkOutcomes;

  const labels = () =>
    [...h.decisionLog.labels.values()].map((l) => ({
      decision: l.decisionId,
      question: l.questionId,
      source: l.source,
      value: l.value,
      by: l.labelledBy,
    }));
  const rows = () => [...h.decisionLog.rows.values()];
  const rowOf = (eventId: string) => rows().find((r) => r.subject.key === eventId);
  const bumps = (id: string) =>
    h.store.publishedEvents.filter(
      (e) =>
        e.type === 'cr.changed' &&
        e.changeRequestId === id &&
        e.data['reason'] === 'decision.park_triaged',
    );

  async function triaged(row: EventLogRow): Promise<void> {
    await triage.onParked(row);
    await triage.settled();
  }

  // A change request at an error park, asked about.
  async function parkedAndAsked(): Promise<{ id: string; decisionId: string }> {
    const id = await crAt(h, 'planning');
    await triaged(park(h, id, `cr-${id}:41`));
    const row = rowOf(`cr-${id}:41`);
    if (row === undefined) throw new Error('not asked');
    return { id, decisionId: row.id };
  }

  beforeEach(async () => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    clock = Date.now() + 60_000;
    model = new FakeDecisionModel();
    registerDecisionModel(model);
    const uses = new FakeModelUses([JEV]);
    await uses.set('decide.park_triage', { entryId: 'e-jev', fallbackEntryIds: [] }, 'test');
    registerModelUses(uses);
    configureDecide({ timeoutMs: 1000, maxInFlight: 8, act: [], captureContent: false });
    triage = new ParkTriage({ logger, captureContent: false });
    outcomes = new ParkOutcomes({ logger });
    await h.systems.add({
      name: SYSTEM_NAME,
      auth0ClientId: 'triage-client',
      customerId: TEST_IDS.customerId,
      createdBy: 'ops@example.com',
    });
  });
  afterEach(() => {
    resetAllPorts();
  });

  describe('a park', () => {
    it('writes its row, bumps the CR, and the page reads the suggestion; a person’s Resume labels it', async () => {
      const id = await crAt(h, 'planning');
      model.script('typesafe/jev-1.13.0', answering('resume', 0.86));
      expect((await suggestion(h, id)).body).toEqual({ data: { status: 'none' } });

      await triaged(park(h, id, `cr-${id}:41`));

      const row = rowOf(`cr-${id}:41`);
      expect(row).toMatchObject({
        purpose: 'park_triage',
        outcome: 'ok',
        mode: 'advise',
        subject: { kind: 'park', key: `cr-${id}:41` },
        changeRequestId: id,
        customerId: TEST_IDS.customerId,
        model: 'typesafe/jev-1.13.0',
      });
      expect(bumps(id)).toHaveLength(1);
      const res = await suggestion(h, id);
      expect(res.status).toBe(200);
      const data = res.body.data as Extract<ParkSuggestion, { status: 'ready' }>;
      expect(data).toMatchObject({
        status: 'ready',
        decisionId: row?.id,
        parkEventId: `cr-${id}:41`,
        model: 'typesafe/jev-1.13.0',
        modelVersion: 'jev-1.13.0',
        band: 'high',
      });
      expect(data.options).toHaveLength(3);
      expect(data.options[0]).toEqual({
        key: 'resume',
        action: 'resume',
        stepIndex: null,
        phaseId: null,
        step: null,
        probability: 0.86,
      });

      expect(
        (await request(h.app).post(`/api/change-requests/${id}/resume`).set(PERSON)).status,
      ).toBe(202);
      expect(labels()).toEqual([
        {
          decision: row?.id,
          question: 'next_action',
          source: 'person',
          value: 'resume',
          by: PERSON_SUB,
        },
      ]);
      // Out of `blocked`, the park is over: nothing to suggest.
      resumed(h, id);
      expect((await suggestion(h, id)).body).toEqual({ data: { status: 'none' } });
    });

    it('writes nothing on a box with no route to the model (the harness’s Null model)', async () => {
      registerDecisionModel(new NullDecisionModel());
      const id = await crAt(h, 'planning');
      await triaged(park(h, id, `cr-${id}:41`));
      expect(rows()).toEqual([]);
      expect(bumps(id)).toEqual([]);
      expect((await suggestion(h, id)).body).toEqual({ data: { status: 'none' } });
    });

    it('names a redo option by its step', async () => {
      const id = await crAt(h, 'planning');
      model.script('typesafe/jev-1.13.0', answering('redo:3', 0.9));
      await triaged(park(h, id, `cr-${id}:41`));
      const data = (await suggestion(h, id)).body.data as Extract<
        ParkSuggestion,
        { status: 'ready' }
      >;
      expect(data.options[0]).toEqual({
        key: 'redo:3',
        action: 'redo',
        stepIndex: 3,
        phaseId: null,
        step: { kind: 'gate', activityType: 'solution_architect', label: 'Design review' },
        probability: 0.9,
      });
    });
  });

  describe('GET /:id/park-suggestion', () => {
    it('answers none while the row is pending, then the answer; a later park reads none until it is answered', async () => {
      const id = await crAt(h, 'planning');
      const answer = held(answering('resume', 0.9));
      model.script('typesafe/jev-1.13.0', answer.reply);
      await triage.onParked(park(h, id, `cr-${id}:41`));
      expect(rowOf(`cr-${id}:41`)?.outcome).toBe('pending');
      expect((await suggestion(h, id)).body).toEqual({ data: { status: 'none' } });
      answer.release();
      await triage.settled();
      expect((await suggestion(h, id)).body.data.status).toBe('ready');

      // Resumed, then parked again: the first answer is not this park's.
      resumed(h, id);
      const again = park(h, id, `cr-${id}:52`);
      expect((await suggestion(h, id)).body).toEqual({ data: { status: 'none' } });
      model.script('typesafe/jev-1.13.0', answering('redo:5', 0.95));
      await triaged(again);
      const data = (await suggestion(h, id)).body.data as Extract<
        ParkSuggestion,
        { status: 'ready' }
      >;
      expect(data.parkEventId).toBe(`cr-${id}:52`);
      expect(data.options[0]?.key).toBe('redo:5');
    });

    it('returns the review band as it is (the page shows nothing there)', async () => {
      const id = await crAt(h, 'planning');
      model.script('typesafe/jev-1.13.0', answering('resume', 0.5));
      await triaged(park(h, id, `cr-${id}:41`));
      expect((await suggestion(h, id)).body.data).toMatchObject({
        status: 'ready',
        band: 'review',
      });
    });

    it('refuses a System, as the CR’s other reads do; 404 for no such change request', async () => {
      const id = await crAt(h, 'planning');
      const refused = await suggestion(h, id, SYSTEM);
      expect(refused.status).toBe(403);
      expect(refused.body.error.code).toBe('SYSTEM_NOT_ALLOWED');
      const missing = await suggestion(h, UNKNOWN_CR);
      expect(missing.status).toBe(404);
    });
  });

  describe('a person’s action at a park, as its label', () => {
    it('labels a cancel, outside the options', async () => {
      const { id, decisionId } = await parkedAndAsked();
      expect(
        (await request(h.app).post(`/api/change-requests/${id}/cancel`).set(PERSON)).status,
      ).toBe(202);
      expect(labels()).toEqual([
        {
          decision: decisionId,
          question: 'next_action',
          source: 'person',
          value: 'cancel',
          by: PERSON_SUB,
        },
      ]);
    });

    it('labels a redo by the step it went back to', async () => {
      const { id, decisionId } = await parkedAndAsked();
      finishStepsBefore(h.store, id);
      const res = await request(h.app)
        .post(`/api/change-requests/${id}/redo`)
        .set(PERSON)
        .send({ activityType: 'solution_architect', expectedRunId: currentRunId(h.store, id) });
      expect(res.status, JSON.stringify(res.body)).toBe(202);
      expect(labels()).toEqual([
        {
          decision: decisionId,
          question: 'next_action',
          source: 'person',
          value: 'redo:2',
          by: PERSON_SUB,
        },
      ]);
    });

    it('labels an override of a gate that ran out of cycles', async () => {
      const id = await crAt(h, 'final_review');
      h.store.activityRecords.set('rec-cr', {
        id: 'rec-cr',
        changeRequestId: id,
        phaseId: null,
        activityType: 'cr_reviewer',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 3,
        inputData: { activityType: 'cr_reviewer' },
        outputData: { decision: 'rejected' },
        errorMessage: null,
        correlationId: 'corr-1',
        deliveredSha: null,
        startedAt: tick(),
        completedAt: tick(),
        createdAt: tick(),
        updatedAt: tick(),
      });
      event(h, id, 'cr.gate.max_cycles', {
        producer: 'cr_reviewer',
        validators: ['cr_reviewer'],
        accumulated: [],
        passed: false,
        mustFixOutstanding: true,
      });
      const parked = park(h, id, `cr-${id}:80`, {
        stepIndex: 10,
        activityType: null,
        reason: 'gate cycle: 1 cycles exhausted with must-fix comments outstanding',
        gate: { phaseId: null, producer: 'cr_reviewer' },
      });
      live(h, id, {
        stepIndex: 10,
        phaseId: null,
        producer: 'cr_reviewer',
        activityRecordIds: ['rec-cr'],
      });
      await triaged(parked);
      const decisionId = rowOf(`cr-${id}:80`)?.id;
      expect(rowOf(`cr-${id}:80`)?.questions.map((q) => q.id)).toEqual([
        'cause',
        'next_action',
        'resume_alone_passes',
      ]);

      const res = await request(h.app)
        .post(`/api/change-requests/${id}/override-review`)
        .set(PERSON)
        .send({ reason: 'the reviewer read the wrong branch' });
      expect(res.status).toBe(202);
      expect(labels()).toEqual([
        {
          decision: decisionId,
          question: 'next_action',
          source: 'person',
          value: 'override',
          by: PERSON_SUB,
        },
      ]);
    });

    it('labels nothing for a Resume of a pause, a System, or the frozen operator’s Resume', async () => {
      const { id } = await parkedAndAsked();
      // The frozen operator's automatic Resume (`sendControlSignal`'s default actor).
      await sendControlSignal(id, 'resume');
      // A System is refused before anything is done.
      expect(
        (await request(h.app).post(`/api/change-requests/${id}/resume`).set(SYSTEM)).status,
      ).toBe(403);
      // Paused since the park: a Resume is of the pause, not at the park.
      setStatus(h, id, 'paused');
      expect(
        (await request(h.app).post(`/api/change-requests/${id}/resume`).set(PERSON)).status,
      ).toBe(202);
      expect(labels()).toEqual([]);
    });

    // 11-rogo-toolsets R2: a person through a model is not a person's own decision at the park.
    it('labels nothing for an act by a person through a model (a via: id)', async () => {
      const { id } = await parkedAndAsked();
      await sendControlSignal(
        id,
        'cancel',
        `via:00000000-0000-4000-8000-0000000000d1:${PERSON_SUB}`,
      );
      expect(labels()).toEqual([]);
    });

    it('finds the row while the model is still answering, and keeps the label when it answers', async () => {
      const id = await crAt(h, 'planning');
      const answer = held(answering('resume', 0.9));
      model.script('typesafe/jev-1.13.0', answer.reply);
      await triage.onParked(park(h, id, `cr-${id}:41`));
      const row = rowOf(`cr-${id}:41`);
      expect(row?.outcome).toBe('pending');

      expect(
        (await request(h.app).post(`/api/change-requests/${id}/resume`).set(PERSON)).status,
      ).toBe(202);
      answer.release();
      await triage.settled();

      expect(rowOf(`cr-${id}:41`)?.outcome).toBe('ok');
      expect(labels()).toEqual([
        {
          decision: row?.id,
          question: 'next_action',
          source: 'person',
          value: 'resume',
          by: PERSON_SUB,
        },
      ]);
    });

    it('labels the current park’s decision, never an earlier park’s', async () => {
      const id = await crAt(h, 'planning');
      await triaged(park(h, id, `cr-${id}:41`));
      resumed(h, id);
      await triaged(park(h, id, `cr-${id}:52`));
      expect(
        (await request(h.app).post(`/api/change-requests/${id}/cancel`).set(PERSON)).status,
      ).toBe(202);
      expect(labels()).toEqual([
        {
          decision: rowOf(`cr-${id}:52`)?.id,
          question: 'next_action',
          source: 'person',
          value: 'cancel',
          by: PERSON_SUB,
        },
      ]);
    });

    it('the merge-and-resume route’s Resume writes no label: a merge-conflict park is never triaged', async () => {
      const parked = await parkedMergeConflict(h);
      // The park as the workflow archives it, with its event id.
      const blocked = h.store.eventLog.findLast((e) => e.eventType === 'cr.blocked');
      if (blocked === undefined) throw new Error('no park');
      blocked.eventId = `cr-${parked.crId}:60`;
      installStoredCrFixture(h.store, parked.crId);
      expect(await triage.onParked(blocked)).toEqual({ triaged: false, why: 'merge_conflict' });

      const view = await request(h.app)
        .get(`/api/change-requests/${parked.crId}/base-conflict`)
        .set(PERSON);
      for (const item of view.body.data.items as { id: string }[]) {
        const decided = await request(h.app)
          .post(`/api/change-requests/${parked.crId}/base-conflict/items/${item.id}/decision`)
          .set(PERSON)
          .send({ baseConflictId: parked.id, outcome: 'left' });
        expect(decided.status).toBe(200);
      }
      const merged = await request(h.app)
        .post(`/api/change-requests/${parked.crId}/base-conflict/merge`)
        .set(PERSON)
        .send({ baseConflictId: parked.id });
      expect(merged.status).toBe(202);
      expect(merged.body.data.resumed).toBe(true);
      expect(projectedInputsOf(h.store, 'resume')).toHaveLength(1);
      expect(rows()).toEqual([]);
      expect(labels()).toEqual([]);
    });
  });

  describe('what a Resume led to, as its outcome', () => {
    it('labels yes when the resumed step gets past the park', async () => {
      const id = await crAt(h, 'planning');
      await triaged(park(h, id, `cr-${id}:41`));
      resumed(h, id);
      const next = event(h, id, 'cr.activity.started', {
        activityRecordId: 'r-1',
        activityType: 'plan_review_l1',
        phaseId: null,
      });
      await outcomes.observe(next);
      expect(labels()).toEqual([
        {
          decision: rowOf(`cr-${id}:41`)?.id,
          question: 'resume_alone_passes',
          source: 'outcome',
          value: true,
          by: 'outcome:resume-passed',
        },
      ]);
    });

    it('labels no when it parks again on the same step first', async () => {
      const id = await crAt(h, 'planning');
      await triaged(park(h, id, `cr-${id}:41`));
      resumed(h, id);
      event(h, id, 'cr.activity.started', {
        activityRecordId: 'r-1',
        activityType: 'release_planner',
        phaseId: null,
      });
      const again = park(h, id, `cr-${id}:52`);
      await outcomes.observe(again);
      expect(labels()).toEqual([
        {
          decision: rowOf(`cr-${id}:41`)?.id,
          question: 'resume_alone_passes',
          source: 'outcome',
          value: false,
          by: 'outcome:parked-again',
        },
      ]);
    });
  });
});
