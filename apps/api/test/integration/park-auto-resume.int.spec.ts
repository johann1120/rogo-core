import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
import { setProjectedControlFixture } from '../_helpers/projected-control-fixture.js';
import { currentRunId, finishStepsBefore } from '../_helpers/redo.js';
// Park auto-resume on the harness (_plans/jev/jev-pilots-implementation.md 7.2, 7.4), with the
// production resumer (`ControlParkResumer`, over `sendControlSignal`) and a fake decision model:
// switched on, an error park's answer sends exactly the control route's `resume` — the same signal,
// the same `cr.control_requested` fact — as `system:decisions`, and labels nothing as a person's;
// off (the default), the same park sends, audits and records nothing. A park the person already
// acted on is stale and sends nothing: their Resume or redo through the routes while the model
// answered, a pause of the parked CR (the workflow says it is paused), a Resume the workflow has
// not acted on yet, a workflow that cannot replay.

import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DECISIONS_ACTOR } from '../../src/change-requests/core/decide/act/park-resume.js';
import {
  registerDecisionActions,
  resetDecisionActions,
} from '../../src/change-requests/core/decide/act/ports/DecisionActions.port.js';
import {
  registerParkResumer,
  resetParkResumer,
} from '../../src/change-requests/core/decide/act/ports/ParkResumer.port.js';
import {
  configureDecide,
  type DecideSettings,
} from '../../src/change-requests/core/decide/decide.js';
import { ParkTriage } from '../../src/change-requests/core/decide/park-triage/ParkTriage.js';
import {
  defaultAnswer,
  FakeDecisionModel,
} from '../../src/change-requests/core/decide/ports/__fakes__/FakeDecisionModel.js';
import {
  type DecisionModelReply,
  type DecisionModelRequest,
  registerDecisionModel,
} from '../../src/change-requests/core/decide/ports/DecisionModel.port.js';
import type { Answer } from '../../src/change-requests/core/decide/types.js';
import type {
  CrStatus,
  WorkflowEventType,
} from '../../src/change-requests/core/domain/workflow.js';
import { ActParkResumer } from '../../src/change-requests/features/next-actions/park-subject.js';
import { registerModelUses } from '../../src/models/core/ports/ModelUses.port.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import { FakeModelUses } from '../../src/shared/core/ports/__fakes__/FakeModelUses.js';
import { fakeEntry } from '../../src/shared/core/ports/__fakes__/FakeProviderRegistry.js';
import { clearActThresholds, setActThresholds } from '../_helpers/act-switches.js';
import { TestDecisionActions } from '../_helpers/store-records.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON_SUB = 'ada@example.com';
const PERSON = { 'x-test-user': PERSON_SUB };
const JEV = fakeEntry({
  id: 'e-jev',
  providerId: 'typesafe',
  servedName: 'jev-1.13.0',
  label: 'Jev 1.13',
  family: 'jev',
  contextWindow: 64_000,
});
const JEV_KEY = 'typesafe/jev-1.13.0';
const logger = pino({ level: 'silent' });
const SETTINGS: DecideSettings = {
  timeoutMs: 1000,
  maxInFlight: 8,
  act: [],
  captureContent: false,
};

let clock = 0;
let seq = 0;
function event(
  h: TestHarness,
  crId: string,
  eventType: WorkflowEventType,
  eventData: Record<string, unknown>,
  eventId?: string,
): EventLogRow {
  seq += 1;
  clock += 1000;
  const at = new Date(clock);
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

function setStatus(h: TestHarness, id: string, status: CrStatus): void {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  h.store.changeRequests.set(id, { ...cr, status });
  installStoredCrFixture(h.store, id);
}

// What the running workflow answers to `getStatus`.
function live(
  h: TestHarness,
  id: string,
  over: { isPaused?: boolean; resumeRequested?: boolean } = {},
): void {
  setProjectedControlFixture(h.store, id, over);
  h.store.workflowQueryResults.set(`cr-${id}:getStatus`, {
    status: h.store.changeRequests.get(id)?.status,
    definitionHash: h.store.crDefinitions.get(id)?.hash ?? null,
    parkedGate: null,
    isPaused: over.isPaused ?? false,
    resumeRequested: over.resumeRequested ?? false,
  });
}

async function started(h: TestHarness): Promise<string> {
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
  setStatus(h, id, 'planning');
  return id;
}

// The workflow's `park`: the status write, then `cr.blocked` with its event id; the workflow
// waiting for a Resume.
function park(h: TestHarness, id: string, eventId: string): EventLogRow {
  setStatus(h, id, 'blocked');
  event(h, id, 'cr.state.changed', { fromStatus: 'planning', toStatus: 'blocked' });
  const row = event(
    h,
    id,
    'cr.blocked',
    {
      blockKind: 'error',
      stepIndex: 6,
      activityType: 'release_planner',
      reason: 'release_planner failed: 429 Too Many Requests from the provider',
    },
    eventId,
  );
  live(h, id);
  return row;
}

// The workflow acting on a Resume.
function resumed(h: TestHarness, id: string): void {
  setStatus(h, id, 'planning');
  event(h, id, 'cr.state.changed', {
    fromStatus: 'blocked',
    toStatus: 'planning',
    reason: 'resume from block',
  });
  live(h, id);
}

// `next_action` Resume at 0.95 and Resume alone at 0.9; held until released when asked.
function answering(
  hold?: Promise<void>,
): (req: DecisionModelRequest) => Promise<DecisionModelReply> {
  return async (req) => {
    await hold;
    const answers: Record<string, Answer> = {};
    for (const q of req.questions) {
      if (q.id === 'next_action' && q.kind === 'choice') {
        const rest = q.options.filter((o) => o.key !== 'resume');
        answers[q.id] = {
          kind: 'choice',
          choice: 'resume',
          probabilities: Object.fromEntries([
            ['resume', 0.95],
            ...rest.map((o) => [o.key, 0.05 / rest.length]),
          ]),
          confidence: 0.9,
        };
      } else if (q.id === 'resume_alone_passes') {
        answers[q.id] = { kind: 'noul', pYes: 0.9 };
      } else {
        answers[q.id] = defaultAnswer(q);
      }
    }
    return {
      ok: true,
      modelVersion: 'jev-1.13.0',
      answers,
      inputTokens: 300,
      outputTokens: 0,
      costUsd: 0.000_012_6,
    };
  };
}

function gate(): { hold: Promise<void>; release: () => void } {
  const opened: (() => void)[] = [];
  const hold = new Promise<void>((resolve) => {
    opened.push(resolve);
  });
  return {
    hold,
    release: () => {
      for (const open of opened) open();
    },
  };
}

function switchOn(): void {
  configureDecide({ ...SETTINGS, act: ['park_triage'] });
  setActThresholds('park_triage', {
    [JEV_KEY]: { next_action: 0.9, resume_alone_passes: 0.8 },
  });
}

describe('park auto-resume (jev Phase 7)', () => {
  let h: TestHarness;
  let model: FakeDecisionModel;
  let actions: TestDecisionActions;
  let triage: ParkTriage;

  const resumes = (id: string) =>
    projectedInputsOf(h.store, 'resume').filter((s) => s.workflowId === `cr-${id}`);
  const actionOf = async (id: string) => (await actions.forChangeRequest(id))[0];

  async function triaged(row: EventLogRow): Promise<void> {
    await triage.onParked(row);
    await triage.settled();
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
    actions = new TestDecisionActions(h.decisionLog, h.store);
    registerDecisionActions(actions);
    registerParkResumer(new ActParkResumer());
    configureDecide(SETTINGS);
    triage = new ParkTriage({ logger, captureContent: false });
  });
  afterEach(() => {
    clearActThresholds();
    configureDecide(SETTINGS);
    resetDecisionActions();
    resetParkResumer();
    resetAllPorts();
  });

  it('off by default: an answer that would pass sends, audits and records nothing', async () => {
    const id = await started(h);
    model.script(JEV_KEY, answering());
    h.audit.clear();
    await triaged(park(h, id, `cr-${id}:41`));

    expect([...h.decisionLog.rows.values()].map((r) => r.outcome)).toEqual(['ok']);
    expect(h.store.sentSignals).toEqual([]);
    expect(h.audit.events).toEqual([]);
    expect(actions.actions.size).toBe(0);
  });

  it('on: the control route’s Resume, as system:decisions, recorded and settled sent', async () => {
    switchOn();
    const id = await started(h);
    model.script(JEV_KEY, answering());
    h.audit.clear();
    await triaged(park(h, id, `cr-${id}:41`));

    expect(resumes(id)).toHaveLength(1);
    expect(resumes(id)[0]?.args[0]).toMatchObject({
      kind: 'resume',
      parkId: h.store.crProjections.get(id)?.state.park?.id,
    });
    // Sent through `act` (_plans/next-actions.md 4.5): the control's line, then the act's.
    expect(h.audit.events).toEqual([
      {
        type: 'cr.control_requested',
        subject: { changeRequestId: id },
        payload: { action: 'resume', by: DECISIONS_ACTOR },
      },
      {
        type: 'next_action.acted',
        subject: { changeRequestId: id },
        payload: {
          by: DECISIONS_ACTOR,
          kind: 'resume',
          subject: { type: 'park', id, version: expect.any(String) },
        },
      },
    ]);
    // A System's Resume is no person's action at the park: no label.
    expect([...h.decisionLog.labels.values()]).toEqual([]);
    expect(await actionOf(id)).toMatchObject({
      parkEventId: `cr-${id}:41`,
      level: 'cr',
      phaseId: null,
      stepIndex: 6,
      by: 'system:decisions',
      outcome: 'sent',
    });
  });

  it('a person’s Resume through the route while the model answered: stale, one Resume only', async () => {
    switchOn();
    const id = await started(h);
    const wait = gate();
    model.script(JEV_KEY, answering(wait.hold));
    const p = park(h, id, `cr-${id}:41`);
    await triage.onParked(p);

    expect(
      (await request(h.app).post(`/api/change-requests/${id}/resume`).set(PERSON)).status,
    ).toBe(202);
    resumed(h, id);
    wait.release();
    await triage.settled();

    expect(resumes(id)).toHaveLength(1);
    expect(h.audit.events.map((e) => e.payload)).toEqual([{ action: 'resume', by: PERSON_SUB }]);
    expect(await actionOf(id)).toMatchObject({
      outcome: 'stale',
      detail: 'the change request is planning, no longer blocked',
    });
  });

  it('a person’s redo through the route while the model answered: stale, no Resume', async () => {
    switchOn();
    const id = await started(h);
    const wait = gate();
    model.script(JEV_KEY, answering(wait.hold));
    await triage.onParked(park(h, id, `cr-${id}:41`));

    finishStepsBefore(h.store, id);
    const redo = await request(h.app)
      .post(`/api/change-requests/${id}/redo`)
      .set(PERSON)
      .send({ activityType: 'solution_architect', expectedRunId: currentRunId(h.store, id) });
    expect(redo.status, JSON.stringify(redo.body)).toBe(202);
    wait.release();
    await triage.settled();

    expect(resumes(id)).toEqual([]);
    // The redo is no input: it replaced the run (_plans/one-redo-always-available.md).
    expect(projectedInputsOf(h.store, 'redo')).toEqual([]);
    expect(h.store.terminatedWorkflows).toHaveLength(1);
    expect(projectedInputsOf(h.store, 'resume')).toHaveLength(0);
    // The redo already moved it into its next run, off the park.
    expect(await actionOf(id)).toMatchObject({
      outcome: 'stale',
      detail: 'the change request is design, no longer blocked',
    });
  });

  it('a paused CR offers no Resume; an already pending Resume is stale; neither sends', async () => {
    switchOn();
    const paused = await started(h);
    model.script(JEV_KEY, answering());
    const first = park(h, paused, `cr-${paused}:41`);
    live(h, paused, { isPaused: true });
    await triaged(first);

    const pending = await started(h);
    model.script(JEV_KEY, answering());
    const second = park(h, pending, `cr-${pending}:41`);
    live(h, pending, { resumeRequested: true });
    await triaged(second);

    expect(h.store.sentSignals).toEqual([]);
    // Canonical park policy offers no Resume while paused, so triage never tries an act.
    expect(await actionOf(paused)).toBeUndefined();
    expect(await actionOf(pending)).toMatchObject({
      outcome: 'stale',
      detail: 'a Resume is pending in the workflow already',
    });
  });

  it('a workflow that cannot replay: the control service refuses, nothing sent', async () => {
    switchOn();
    const id = await started(h);
    model.script(JEV_KEY, answering());
    h.store.stuckWorkflows = new Map([
      [`cr-${id}`, { attempt: 7, reason: 'nondeterminism: the workflow code changed' }],
    ]);
    h.audit.clear();
    await triaged(park(h, id, `cr-${id}:41`));

    expect(h.store.sentSignals).toEqual([]);
    // Nothing sent; the act's refusal is its one line.
    expect(h.audit.events).toEqual([
      {
        type: 'next_action.refused',
        subject: { changeRequestId: id },
        payload: expect.objectContaining({
          by: DECISIONS_ACTOR,
          code: 'refused_by_domain',
          kind: 'resume',
        }),
      },
    ]);
    const action = await actionOf(id);
    expect(action?.outcome).toBe('stale');
    expect(action?.detail).toContain('cannot be controlled');
  });
});
