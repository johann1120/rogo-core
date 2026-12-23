import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
// The CR read tools get to the cause first (_plans/failure-logging-and-diagnosis.md, 6.4 and 6.5):
// `explain_cr` names a failure's activity, kind and inner message from the workflow's recorded
// `failure`, and the pending activity's last failure; `cr_events` returns event ids, caps each
// event's data, filters by type in the query and reads one event whole. The answers as they were
// before Phase 6 are pinned in `cr-read-tools.baseline.spec.ts`.

import { randomUUID } from 'node:crypto';
import {
  CR_EVENT_DATA_MAX_BYTES,
  crEventsResultSchema,
  explainCrResultSchema,
} from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowEventType } from '../../src/change-requests/core/domain/workflow.js';
import { getCrEvidence } from '../../src/change-requests/core/ports/CrEvidence.port.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import {
  crEvents,
  explainCr,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import {
  fakeCrEvidenceRows,
  seedFakeCrEvidence,
} from '../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { HttpError } from '../../src/shared/features/_shared/httpErrors.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installStoredCrFixture } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, seedChangeRequest, type TestHarness } from './_setup.js';

const OPS = {
  kind: 'system',
  id: 'ops-system',
  customerId: null,
} as unknown as OperationsSystem;

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});

// The terminal failure as the workflow's catch records it (2.1).
const TERMINAL_FAILURE = {
  message: 'Activity task timed out',
  type: 'TimeoutFailure',
  chain: [
    { type: 'ActivityFailure', message: 'Activity task failed' },
    { type: 'TimeoutFailure', message: 'Activity task timed out' },
  ],
  failureKind: 'timeout',
  timeoutType: 'START_TO_CLOSE',
  activityType: 'executeStep',
  activityId: '12',
};

async function failedWith(payload: Record<string, unknown>): Promise<string> {
  const cr = await seedChangeRequest(h, { title: 'Failed' });
  await setCrFixtureStatus(h.store, cr.id, 'failed');
  const projected = h.store.crProjections.get(cr.id);
  if (projected === undefined) throw new Error('no projection');
  const evidence = await getCrEvidence().save({
    changeRequestId: cr.id,
    generation: 0,
    key: 'terminal',
    kind: 'event',
    payload,
  });
  const next = structuredClone(projected.state);
  next.seq += 1;
  if (next.lifecycle.kind !== 'terminal') throw new Error('not terminal');
  next.lifecycle.evidenceRefs = [{ kind: 'event', id: evidence.id }];
  await getCrStateProjection().project(next, 'corr');
  return cr.id;
}

// A change request parked on a failed step, its reason evidence carrying `failure` when given.
async function parkedWith(failure: Record<string, unknown> | null): Promise<string> {
  const cr = await seedChangeRequest(h, { title: 'Stuck', status: 'blocked' });
  const now = new Date();
  h.store.activityRecords.set('ar-failed', {
    id: 'ar-failed',
    changeRequestId: cr.id,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: null,
    status: 'failed',
    attemptNumber: 3,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: 'Complete result exceeds size limit.',
    correlationId: 'corr-worker',
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
  h.store.eventLog.push({
    id: randomUUID(),
    eventType: 'cr.blocked',
    changeRequestId: cr.id,
    correlationId: 'corr',
    occurredAt: now,
    entityType: 'change_request',
    entityId: cr.id,
    eventData: {
      reason: 'Complete result exceeds size limit.',
      blockKind: 'error',
      stepIndex: 2,
      gate: null,
    },
    createdAt: now,
  });
  installStoredCrFixture(h.store, cr.id);
  if (failure !== null) {
    const reason = fakeCrEvidenceRows(h.store).get(`fixture-reason:${cr.id}`);
    if (reason === undefined) throw new Error('no reason evidence');
    seedFakeCrEvidence(h.store, cr.id, {
      ...reason,
      payload: { ...reason.payload, failure },
    });
  }
  return cr.id;
}

describe('explain_cr names the failure (6.4)', () => {
  it('returns each projected origin and marks incomplete historical evidence without inventing work', async () => {
    const crId = await failedWith({
      outcome: 'failed',
      reason: 'No current attempt',
      failure: null,
    });
    const service = getCrSnapshotService();
    const snapshot = await service.getSnapshot(crId, null);
    if (!snapshot) throw new Error('missing snapshot');
    const row = {
      id: 'finding:r1:b',
      recordId: 'r1',
      findingId: 'b',
      problem: 'Host list',
      toHold: 'Exercise host-only key',
      obligationId: 'rule',
      producer: 'developer',
      reviewer: 'review',
      status: 'open' as const,
      owner: 'doer' as const,
    };
    const spy = vi.spyOn(service, 'getSnapshot').mockResolvedValueOnce({
      ...snapshot,
      gateCheckpoints: [
        {
          runId: null,
          gateStepId: 'gate',
          phaseId: null,
          producer: 'developer',
          checkpoints: [],
          findingHistory: [row],
          reconciliation: ['r0'],
        },
      ],
    });
    try {
      const result = explainCrResultSchema.parse(
        await explainCr(OPS, { changeRequestId: crId }, EVERYONE),
      );
      expect(result.findingHistory).toEqual([row]);
      expect(result.says).toContain('r0');
    } finally {
      spy.mockRestore();
    }
  });
  it('a terminal failure with its `failure`: the activity, failureKind, type and inner message', async () => {
    const crId = await failedWith({
      outcome: 'failed',
      reason: 'Activity task timed out',
      failure: TERMINAL_FAILURE,
    });
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(explainCrResultSchema.parse(result)).toBeTruthy();
    expect(result.problem).toMatchObject({
      kind: 'failed',
      reason: 'Activity task timed out',
      // The snapshot names no step for a terminal failure; the failure does.
      activityType: 'executeStep',
      failureKind: 'timeout',
      failureType: 'TimeoutFailure',
      timeoutType: 'START_TO_CLOSE',
    });
    expect(result.says).toContain(
      'It failed at executeStep: Activity task timed out. Its failure: timeout (TimeoutFailure START_TO_CLOSE).',
    );
    // A failed change request has no redo, whatever activity its failure names.
    expect(result.redo).toBeNull();
  });

  it('an ApplicationFailure: its application type is the failure type', async () => {
    const crId = await failedWith({
      outcome: 'failed',
      reason: 'git push rejected',
      failure: {
        message: 'git push rejected',
        type: 'ApplicationFailure',
        chain: [],
        failureKind: 'application',
        nonRetryable: true,
        applicationType: 'GitPushError',
        activityType: 'pushBranch',
      },
    });
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(result.problem).toMatchObject({
      activityType: 'pushBranch',
      failureKind: 'application',
      failureType: 'GitPushError',
      timeoutType: null,
    });
  });

  it('a kind the read does not know reads `unknown`', async () => {
    const crId = await failedWith({
      reason: 'odd',
      failure: { type: 'Error', failureKind: 'heartbeat' },
    });
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(result.problem).toMatchObject({
      activityType: null,
      failureKind: 'unknown',
      failureType: 'Error',
    });
  });

  it('old evidence with no `failure` keeps today’s text and gets nulls', async () => {
    const crId = await failedWith({
      reason: 'Activity task failed',
      activityType: 'developer',
      failureKind: 'heartbeat',
    });
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(result.says).toBe(
      'CR-1 is failed: it is not in flight, and there is nothing to call next. It failed: Activity task failed. The workflow: Activity task failed.',
    );
    expect(result.problem).toMatchObject({
      reason: 'Activity task failed',
      activityType: null,
      failureKind: null,
      failureType: null,
      timeoutType: null,
    });
  });

  it('a step parked on a failed call: its StepFailure rides on the problem', async () => {
    const crId = await parkedWith({
      type: 'ServerFailure',
      failureKind: 'server',
      nonRetryable: true,
      activityType: 'solution_architect',
    });
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(explainCrResultSchema.parse(result)).toBeTruthy();
    expect(result.problem).toMatchObject({
      kind: 'blocked',
      reason: 'Complete result exceeds size limit.',
      activityType: 'solution_architect',
      activityRecordId: 'ar-failed',
      failureKind: 'server',
      failureType: 'ServerFailure',
      timeoutType: null,
    });
    expect(result.says).toContain(
      // A reason that ends in its own full stop gets no second one, in either sentence.
      'It parked at solution_architect: Complete result exceeds size limit. Its failure: server (ServerFailure). The workflow: Complete result exceeds size limit.',
    );
  });

  it('the pending activity and its last failure, from the engine', async () => {
    const crId = await parkedWith(null);
    h.store.pendingActivities = new Map([
      [
        `cr-${crId}`,
        {
          state: 'scheduled',
          scheduledAt: new Date().toISOString(),
          attempt: 4,
          lastHeartbeatAt: null,
          activityType: 'executeStep',
          lastFailure: {
            message: 'connect ECONNREFUSED 127.0.0.1:5432',
            type: 'Error',
            failureKind: 'application',
            nonRetryable: false,
            lastWorkerIdentity: 'worker@box',
          },
        },
      ],
    ]);
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(explainCrResultSchema.parse(result)).toBeTruthy();
    expect(result.workflow?.pendingActivity).toEqual({
      activityType: 'executeStep',
      attempt: 4,
      lastFailure: {
        message: 'connect ECONNREFUSED 127.0.0.1:5432',
        type: 'Error',
        failureKind: 'application',
      },
    });
    expect(result.says).toContain(
      'Its pending executeStep is on attempt 4; the last failed (application, Error): connect ECONNREFUSED 127.0.0.1:5432.',
    );
  });

  it('a first attempt: the pending activity with no last failure, the step’s type when the engine names none', async () => {
    const crId = await parkedWith(null);
    h.store.pendingActivities = new Map([
      [
        `cr-${crId}`,
        {
          state: 'started',
          scheduledAt: new Date().toISOString(),
          attempt: 1,
          lastHeartbeatAt: null,
        },
      ],
    ]);
    const result = await explainCr(OPS, { changeRequestId: crId }, EVERYONE);
    expect(result.workflow?.pendingActivity).toEqual({
      activityType: 'solution_architect',
      attempt: 1,
      lastFailure: null,
    });
    expect(result.problem?.failureKind).toBeNull();
  });
});

// ── cr_events (6.5) ──

function eventRow(
  crId: string,
  id: string,
  type: WorkflowEventType,
  occurredAt: Date,
  data: Record<string, unknown>,
): EventLogRow {
  return {
    id,
    eventType: type,
    changeRequestId: crId,
    correlationId: `corr-${id}`,
    occurredAt,
    entityType: 'change_request',
    entityId: crId,
    eventData: data,
    createdAt: occurredAt,
  };
}

const BIG = { output: 'é'.repeat(5000) };

async function seedEvents(): Promise<string> {
  const cr = await seedChangeRequest(h, { title: 'Events' });
  const now = Date.now();
  h.store.eventLog.push(
    eventRow(cr.id, 'ev-1', 'cr.state.changed', new Date(now - 4000), { toStatus: 'design' }),
    eventRow(cr.id, 'ev-2', 'cr.activity.blocked', new Date(now - 3000), BIG),
    eventRow(cr.id, 'ev-3', 'cr.state.changed', new Date(now - 2000), { toStatus: 'blocked' }),
    eventRow(cr.id, 'ev-4', 'cr.workflow.failed', new Date(now - 1000), { error: 'boom' }),
    eventRow(randomUUID(), 'ev-x', 'cr.workflow.failed', new Date(now - 1000), {}),
  );
  return cr.id;
}

describe('cr_events (6.5)', () => {
  it('data over the cap is its size in bytes and a preview; under it, whole', async () => {
    const crId = await seedEvents();
    const result = await crEvents(OPS, { changeRequestId: crId, limit: 100, turns: false });
    expect(crEventsResultSchema.parse(result)).toEqual(result);
    expect(result.events.map((e) => e.id)).toEqual(['ev-1', 'ev-2', 'ev-3', 'ev-4']);
    const serialized = JSON.stringify(BIG);
    const bytes = Buffer.byteLength(serialized, 'utf8');
    // Multi-byte characters: the cap counts bytes, not characters.
    expect(serialized.length).toBeLessThan(CR_EVENT_DATA_MAX_BYTES * 2);
    expect(bytes).toBeGreaterThan(CR_EVENT_DATA_MAX_BYTES);
    expect(result.events[1]?.data).toEqual({
      truncated: bytes,
      preview: serialized.slice(0, 1000),
    });
    expect(result.events[0]?.data).toEqual({ toStatus: 'design' });
    expect(result.says).toContain('The data of 1 event is cut');
  });

  it('`types` filters in the query, before the page is cut', async () => {
    const crId = await seedEvents();
    const result = await crEvents(OPS, {
      changeRequestId: crId,
      limit: 1,
      turns: false,
      types: ['cr.workflow.failed'],
    });
    // A page of one after the filter: the failed event, not the CR's first event.
    expect(result.events.map((e) => e.id)).toEqual(['ev-4']);
    expect(result.truncated).toBe(true);
    expect(result.says).toContain('1 event of cr.workflow.failed, oldest first;');
    const none = await crEvents(OPS, {
      changeRequestId: crId,
      limit: 10,
      turns: false,
      types: ['cr.gate.overridden'],
    });
    expect(none.events).toEqual([]);
    expect(none.says).toBe('No events of cr.gate.overridden in the replay window.');
  });

  it('one event by id: capped, or whole with `full`', async () => {
    const crId = await seedEvents();
    const capped = await crEvents(OPS, {
      changeRequestId: crId,
      limit: 100,
      turns: false,
      eventId: 'ev-2',
    });
    expect(crEventsResultSchema.parse(capped)).toEqual(capped);
    expect(capped.events).toHaveLength(1);
    expect(capped.events[0]?.data).toHaveProperty('truncated');
    expect(capped.says).toContain('ask again with `full: true`');
    const whole = await crEvents(OPS, {
      changeRequestId: crId,
      limit: 100,
      turns: false,
      eventId: 'ev-2',
      full: true,
    });
    expect(whole.events[0]).toMatchObject({ id: 'ev-2', type: 'cr.activity.blocked', data: BIG });
    expect(whole.truncated).toBe(false);
  });

  it('another change request’s event, or none, is not found; `full` without an id is refused', async () => {
    const crId = await seedEvents();
    await expect(
      crEvents(OPS, {
        changeRequestId: crId,
        limit: 100,
        turns: false,
        eventId: 'ev-x',
        full: true,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      crEvents(OPS, { changeRequestId: crId, limit: 100, turns: false, eventId: 'nope' }),
    ).rejects.toMatchObject({ statusCode: 404 });
    const refused = crEvents(OPS, { changeRequestId: crId, limit: 100, turns: false, full: true });
    await expect(refused).rejects.toBeInstanceOf(HttpError);
    await expect(refused).rejects.toMatchObject({ statusCode: 400, code: 'EVENT_ID_REQUIRED' });
  });
});
