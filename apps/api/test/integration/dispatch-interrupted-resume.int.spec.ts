import {
  installProjectedInputUpdates,
  installProjectedScenario as installStoredCrFixture,
  projectedInputsOf,
} from '../_helpers/cr-state-controls.js';
import { setProjectedControlFixture } from '../_helpers/projected-control-fixture.js';
// The Dispatcher's resume of an interrupted park — `unblock_cr`'s `interrupted` row
// (_plans/dispatcher-keeps-work-moving.md 3.6, 6.7; _plans/mvp-rework/01-session-resume.md,
// Decision 8) — through the production resumer: an `UnblockService` wired as the root wires it
// (`CoreUnblockFacts` over the running ports, `unblockActs`, `ControlParkResumer` over
// `sendControlSignal`), on the harness's fakes. A park with `cause: 'interrupted'` gets exactly the
// control route's `resume` — the same signal, the same `cr.control_requested` fact — as
// `system:dispatcher`; a workflow a person paused, and one with a Resume pending, refuse it and
// nothing is sent. Park triage leaves such a park alone (`interrupted`), so one owner acts.

import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { considerParkResume } from '../../src/change-requests/core/decide/act/park-resume.js';
import {
  getParkResumer,
  registerParkResumer,
  resetParkResumer,
} from '../../src/change-requests/core/decide/act/ports/ParkResumer.port.js';
import type { TriagedPark } from '../../src/change-requests/core/decide/park-triage/state.js';
import { getDecisionLog } from '../../src/change-requests/core/decide/ports/DecisionLog.port.js';
import { getParkFacts } from '../../src/change-requests/core/decide/ports/ParkFacts.port.js';
import type { CrStatus } from '../../src/change-requests/core/domain/workflow.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getPipelineView } from '../../src/change-requests/core/ports/PipelineView.port.js';
import { getRedoRequests } from '../../src/change-requests/core/ports/RedoRequests.port.js';
import { DEFAULT_UNBLOCK_CONFIG } from '../../src/change-requests/core/unblock/config.js';
import { CoreUnblockFacts } from '../../src/change-requests/core/unblock/read-facts.js';
import { UnblockService } from '../../src/change-requests/core/unblock/UnblockService.js';
import { ActParkResumer } from '../../src/change-requests/features/next-actions/park-subject.js';
import { unblockActs } from '../../src/change-requests/features/unblock-acts.js';
import { FakeActionHistory } from '../../src/dispatch/core/ports/__fakes__/FakeActionHistory.js';
import { getSubscriptionStore } from '../../src/models/core/ports/SubscriptionStore.port.js';
import { actorId, DISPATCHER } from '../../src/shared/core/domain/actor.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';

import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const PERSON = { 'x-test-user': 'ada@example.com' };
const BY = actorId(DISPATCHER);

let clock = 0;
let seq = 0;

function setStatus(h: TestHarness, id: string, status: CrStatus): void {
  const cr = h.store.changeRequests.get(id);
  if (cr === undefined) throw new Error('no CR');
  h.store.changeRequests.set(id, { ...cr, status });
  installStoredCrFixture(h.store, id);
}

function event(
  h: TestHarness,
  crId: string,
  eventType: EventLogRow['eventType'],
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
  setStatus(h, id, 'design');
  return id;
}

// The workflow's park of a step whose run was interrupted (a worker restart).
function parkInterrupted(h: TestHarness, id: string, eventId: string): EventLogRow {
  setStatus(h, id, 'blocked');
  event(h, id, 'cr.state.changed', { fromStatus: 'design', toStatus: 'blocked' });
  const row = event(
    h,
    id,
    'cr.blocked',
    {
      stepIndex: 2,
      activityType: 'solution_architect',
      blockKind: 'error',
      reason: 'Interrupted: the worker shut down while the step ran',
      cause: 'interrupted',
    },
    eventId,
  );
  live(h, id);
  return row;
}

describe('the Dispatcher resumes an interrupted park through unblock_cr and ControlParkResumer', () => {
  let h: TestHarness;
  let history: FakeActionHistory;
  let unblock: UnblockService;

  const resumes = (id: string) =>
    projectedInputsOf(h.store, 'resume').filter((s) => s.workflowId === `cr-${id}`);

  // What the Dispatcher's pass asks of it for a blocked change request.
  const act = (id: string) =>
    unblock.unblock({ changeRequestId: id, mode: 'act', by: BY, held: null });

  beforeEach(() => {
    h = buildTestApp();
    installProjectedInputUpdates(h.store);
    clock = Date.now() + 60_000;
    registerParkResumer(new ActParkResumer());
    // After every park: the facts read at the park's time, no grace to wait out.
    const now = () => new Date(clock + 1000);
    history = new FakeActionHistory(now);
    // As the root's `unblockService()` wires it, the interrupted row on (its default).
    unblock = new UnblockService({
      facts: new CoreUnblockFacts({
        parks: getParkFacts(),
        pipeline: getPipelineView(),
        records: getActivityRecordRepository(),
        subscriptions: getSubscriptionStore(),
        redos: getRedoRequests(),
        // Park triage's automatic Resume acted on no park here.
        decisionActions: { forChangeRequest: () => Promise.resolve([]) },
        history,
        degraded: () => Promise.resolve(null),
        now,
      }),
      history,
      acts: unblockActs,
      resumer: getParkResumer(),
      parks: getParkFacts(),
      redos: getRedoRequests(),
      decisionLog: getDecisionLog(),
      logger: pino({ level: 'silent' }),
      config: {
        ...DEFAULT_UNBLOCK_CONFIG,
        graceMs: 0,
        rows: { interrupted: true },
        maxInterruptResumes: 2,
      },
      now,
    });
  });
  afterEach(() => {
    resetParkResumer();
    resetAllPorts();
  });

  it('sends the control route’s resume as system:dispatcher, with its audit fact, recorded done', async () => {
    const id = await started(h);
    parkInterrupted(h, id, `cr-${id}:41`);
    h.audit.clear();

    const out = await act(id);

    expect(out).toMatchObject({
      row: 'interrupted',
      action: 'resume_interrupted',
      alone: true,
      outcome: 'acted',
    });
    expect(resumes(id)).toHaveLength(1);
    expect(resumes(id)[0]?.args[0]).toMatchObject({
      kind: 'resume',
      parkId: h.store.crProjections.get(id)?.state.park?.id,
    });
    expect(h.audit.events).toEqual([
      {
        type: 'cr.control_requested',
        subject: { changeRequestId: id },
        payload: { action: 'resume', by: 'system:dispatcher' },
      },
      {
        type: 'next_action.acted',
        subject: { changeRequestId: id },
        payload: {
          by: 'system:dispatcher',
          kind: 'resume',
          subject: {
            id,
            type: 'park',
            version: expect.any(String),
          },
        },
      },
    ]);
    expect(history.entries).toMatchObject([
      {
        service: 'unblock_cr',
        mode: 'act',
        action: 'resume_interrupted',
        outcome: 'done',
        stepKey: 'cr:cr:2',
        by: 'system:dispatcher',
        claimKey: `unblock_cr:${id}:park:cr-${id}:41:resume_interrupted`,
      },
    ]);
  });

  it('a workflow a person paused is not its own: nothing claimed, nothing sent', async () => {
    const id = await started(h);
    parkInterrupted(h, id, `cr-${id}:41`);
    live(h, id, { isPaused: true });

    const out = await act(id);

    // The person's pause is read before anything is claimed: rule 3 claimed and was refused by the
    // Resume's own checks; `unblock_cr` leaves a paused change request alone outright.
    expect(out.mine).toBe(false);
    expect(out.outcome).toBe('nothing');
    expect(out.why).toContain('paused');
    expect(resumes(id)).toEqual([]);
    expect(history.entries.filter((e) => e.mode === 'act' && e.claimKey !== null)).toEqual([]);
  });

  it('a Resume pending in the workflow refuses it: nothing sent', async () => {
    const id = await started(h);
    parkInterrupted(h, id, `cr-${id}:41`);
    live(h, id, { resumeRequested: true });

    const out = await act(id);

    expect(out.outcome).toBe('refused');
    expect(out.outcomeDetail).toBe('a Resume is pending in the workflow already');
    expect(resumes(id)).toEqual([]);
  });

  it('park triage skips an interrupted park (`interrupted`): the Dispatcher owns it', async () => {
    const id = await started(h);
    const row = parkInterrupted(h, id, `cr-${id}:41`);
    const park: TriagedPark = {
      park: {
        eventId: `cr-${id}:41`,
        at: row.occurredAt,
        blockKind: 'error',
        reason: 'Interrupted: the worker shut down while the step ran',
        stepIndex: 2,
        activityType: 'solution_architect',
        phaseId: null,
        gate: null,
        ranOutOfCycles: false,
        cause: 'interrupted',
      },
      level: 'cr',
      phase: null,
      step: null,
      gatePark: false,
      actions: [],
      activityRecordId: null,
    };
    // An answer that would act on any other error park.
    const outcome = await considerParkResume(
      {
        changeRequestId: id,
        park,
        result: {
          status: 'answered',
          decisionId: 'd-1',
          model: 'typesafe/jev-1.13.0',
          modelVersion: 'jev-1.13.0',
          mode: 'act',
          answers: {
            next_action: {
              kind: 'choice',
              choice: 'resume',
              probabilities: { resume: 0.99, unknown: 0.01 },
              confidence: 0.98,
            },
            resume_alone_passes: { kind: 'noul', pYes: 0.99 },
          },
        },
      },
      { logger: pino({ level: 'silent' }) },
    );
    expect(outcome).toEqual({ resumed: false, why: 'interrupted' });
    expect(resumes(id)).toEqual([]);
  });
});
