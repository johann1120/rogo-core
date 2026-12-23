// Baseline (_plans/failure-logging-and-diagnosis.md, 0.2): what `explain_cr`, `cr_events` and
// `GET /change-requests/:id/events` answer TODAY, on fixture change requests in the in-memory
// harness — a failed one (terminal), one parked on a failed step, one parked at an exhausted gate,
// and a running one. Phase 6 changes these on purpose (6.4: `problem` and the `says` line name the
// activity and the inner message; 6.5: `cr_events` caps `data`, gains an event id and filters by
// type in the query). A change to any expectation here is made in the phase that means it, named.
//
// Each read runs its own harness: the in-flight read is cached per customer, so a second change
// request seeded in the same test is not in it.

import { randomUUID } from 'node:crypto';

import type {
  CrProgressGate,
  CrProgressState,
  ExplainCrResult,
  FindCrMatch,
} from '@rogo/api-schemas';
import {
  crEventsResultSchema,
  crLogsResultSchema,
  crStatusSchema,
  explainCrResultSchema,
} from '@rogo/api-schemas';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { FakeCrLogSource } from '../../src/change-requests/core/agent-interface/__fakes__/FakeCrLogSource.js';
import { renderCrNow } from '../../src/change-requests/core/agent-interface/answers/cr.js';
import {
  getCrLogSource,
  registerCrLogSource,
} from '../../src/change-requests/core/agent-interface/CrLogSource.port.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { WorkflowEventType } from '../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrEvidence } from '../../src/change-requests/core/ports/CrEvidence.port.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { createCrState } from '../../src/change-requests/core/state/index.js';
import {
  crEvents,
  crLogs,
  explainCr,
  type OperationsSystem,
} from '../../src/change-requests/features/agent-interface/read-tools.js';
import { LokiRunLogSource } from '../../src/run-insights/infrastructure/observability/run-record/LokiRunLogSource.js';
import type { EventLogRow } from '../../src/shared/core/domain/event-log.js';
import { setCrFixtureStatus } from '../_helpers/cr-fixture-status.js';
import { installStoredCrFixture, placeFixtureAttempts } from '../_helpers/projected-cr-fixture.js';
import { makeRedoable } from '../_helpers/redo.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import {
  buildTestApp,
  resetAllPorts,
  seedChangeRequest,
  TEST_IDS,
  type TestHarness,
} from './_setup.js';

const OPS = {
  kind: 'system',
  id: 'ops-system',
  customerId: null,
} as unknown as OperationsSystem;

// The first change request a fresh harness creates, and its customer and repository.
// One later than before early-lint-and-lint-limits Phase 4: the harness seeds one more row (the
// `base_verification` activity's global assignment).
const CR = '00000000-0000-4000-8000-000000000071';
const CUSTOMER = '00000000-0000-4000-8000-000000000002';
const REPOSITORY = TEST_IDS.repositoryId;
const T = '<time>';

// The tool's answer as the wire carries it, every ISO time made `<time>`.
function wire(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value).replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, T),
  ) as unknown;
}

async function explained(changeRequestId: string): Promise<ExplainCrResult> {
  const result = await explainCr(OPS, { changeRequestId }, EVERYONE);
  // Held to the result schema the MCP route serves it under.
  expect(explainCrResultSchema.parse(result)).toBeTruthy();
  return result;
}

// The cr-now block `answer_cr_now` prints from this `explain_cr`, its times fixed.
function crNowOf(result: ExplainCrResult): string[] {
  const match: FindCrMatch = {
    changeRequestId: result.changeRequestId,
    displayNumber: result.displayNumber,
    title: result.title,
    repositoryId: REPOSITORY,
    repositoryName: 'Test Repository',
    customerId: CUSTOMER,
    status: crStatusSchema.parse(result.status),
  };
  const text = renderCrNow(
    { match, explained: result, logs: null },
    { env: 'local', readAt: '2026-10-18T22:14:00.000Z', apiSha: 'abc1234', webUrl: 'https://web' },
  );
  return text.replaceAll(/\d{4}-\d\d-\d\dT\d\d:\d\dZ/g, '<minute>').split('\n');
}

let h: TestHarness;
beforeEach(() => {
  h = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});

describe('explain_cr, today', () => {
  it('a failed change request: not in flight, the terminal reason, no activity named', async () => {
    const cr = await seedChangeRequest(h, { title: 'Failed' });
    expect(cr.id).toBe(CR);
    await setCrFixtureStatus(h.store, cr.id, 'failed');
    // The workflow's terminal evidence carries only `reason` (view.ts reads nothing else).
    const projected = h.store.crProjections.get(cr.id);
    if (projected === undefined) throw new Error('no projection');
    const evidence = await getCrEvidence().save({
      changeRequestId: cr.id,
      generation: 0,
      key: 'terminal',
      kind: 'event',
      payload: {
        reason: 'Activity task failed',
        activityType: 'developer',
        failureKind: 'heartbeat',
      },
    });
    const next = structuredClone(projected.state);
    next.seq += 1;
    if (next.lifecycle.kind !== 'terminal') throw new Error('not terminal');
    next.lifecycle.evidenceRefs = [{ kind: 'event', id: evidence.id }];
    await getCrStateProjection().project(next, 'corr');

    const result = await explained(cr.id);
    expect(wire(result)).toEqual({
      says: 'CR-1 is failed: it is not in flight, and there is nothing to call next. It failed: Activity task failed. The workflow: Activity task failed.',
      changeRequestId: CR,
      displayNumber: 'CR-1',
      title: 'Failed',
      status: 'failed',
      changeRequest: null,
      facts: null,
      // Only `reason` reaches the problem: the evidence's top-level activityType and failureKind
      // do not — 6.4 reads them from `failure`, which this old-shaped evidence lacks.
      problem: {
        kind: 'failed',
        reason: 'Activity task failed',
        activityType: null,
        phaseId: null,
        activityRecordId: null,
        overridable: false,
        at: T,
        // 6.4: the failure facts, null for evidence that recorded none (it has no `failure`).
        failureKind: null,
        failureType: null,
        timeoutType: null,
        // Additive (cr-diagnosis-finds-the-cause 2.3): no cause chain recorded.
        causeChain: null,
        // run-logging-and-error-handling 2.11: the innermost cause's evidence; none recorded.
        evidence: null,
      },
      // Additive (cr-diagnosis-finds-the-cause 2.2): no failed record, no attempt.
      attempt: null,
      workflow: {
        workflowId: `cr-${CR}`,
        source: 'projection',
        generation: 0,
        seq: 2,
        updatedAt: T,
        status: 'failed',
        currentActivityType: null,
        paused: false,
        problem: 'Activity task failed',
        // 6.4: the engine's pending activity; none is pending here.
        pendingActivity: null,
      },
      parkSuggestion: { status: 'none' },
      redo: null,
      redoRequests: [],
      prUrl: null,
      // cr-assist-tool-limits Phase 4: the projection beside the live workflow's own state.
      freshness: {
        projected: { generation: 0, seq: 2 },
        live: null,
        behind: false,
        projectedAt: T,
        read: 'none',
      },
    });
    expect(crNowOf(result)).toEqual([
      '── rogo cr-now · local · CR-1 ──',
      'CR-1        Failed',
      'repository  Test Repository',
      'status      failed',
      'state       —',
      'since       <minute>',
      'says        failed at its last step',
      'pr          —',
      'errors      —',
      `open        https://web/change-requests/${CR}`,
      'read at     <minute> · api abc1234',
      '── end ──',
    ]);
  });

  it('parked on a failed step: stuck, step_failed with the record and attempt, retry next', async () => {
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
      errorMessage: 'Activity task failed',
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
      eventData: { reason: 'Activity task failed', blockKind: 'error', stepIndex: 2, gate: null },
      createdAt: now,
    });
    installStoredCrFixture(h.store, cr.id);
    // What a redo of the failed step needs: its run, its worktree, the steps before it finished.
    await makeRedoable(h.store, cr.id);

    const result = await explained(cr.id);
    const cause = {
      kind: 'step_failed',
      identity: {
        activityType: 'solution_architect',
        phase: null,
        failedRecordId: 'ar-failed',
        attempt: 3,
      },
      key: `${CR}:step_failed:activityType=solution_architect|attempt=3|failedRecordId=ar-failed|phase=-`,
    };
    const factsSays =
      'CR-1 is parked: a step failed at solution architect on attempt 3: Activity task failed.';
    // The park's primary offer, every offer beside it (_plans/next-actions.md 4.5).
    const nextAction = expect.objectContaining({
      tool: 'act',
      also: ['next_actions'],
      link: null,
      says: 'Resume: Runs the step again on the same branch. Send it with act (kind resume). Or: Redo from Solution Architect.',
      offers: [
        expect.objectContaining({ kind: 'resume', primary: true }),
        expect.objectContaining({ kind: 'redo' }),
      ],
    });
    const { redo, ...rest } = wire(result) as Record<string, unknown>;
    expect(rest).toEqual({
      says: `${factsSays} It parked at solution_architect: Activity task failed. The workflow: Activity task failed.`,
      changeRequestId: CR,
      displayNumber: 'CR-1',
      title: 'Stuck',
      status: 'blocked',
      changeRequest: {
        id: CR,
        number: 1,
        displayNumber: 'CR-1',
        title: 'Stuck',
        repositoryId: REPOSITORY,
        customerId: CUSTOMER,
        status: 'blocked',
        state: 'stuck',
        cause,
        says: factsSays,
        nextAction,
        since: T,
      },
      facts: {
        changeRequestId: CR,
        displayNumber: 'CR-1',
        status: 'blocked',
        state: 'stuck',
        step: {
          activityType: 'solution_architect',
          label: 'solution architect',
          phase: null,
          cycle: null,
        },
        cause,
        says: factsSays,
        nextAction,
        since: T,
      },
      problem: {
        kind: 'blocked',
        reason: 'Activity task failed',
        activityType: 'solution_architect',
        phaseId: null,
        activityRecordId: 'ar-failed',
        overridable: false,
        at: T,
        // 6.4: the failure facts, null for evidence that recorded none (it has no `failure`).
        failureKind: null,
        failureType: null,
        timeoutType: null,
        // Additive (cr-diagnosis-finds-the-cause 2.3): no cause chain recorded.
        causeChain: null,
        // run-logging-and-error-handling 2.11: the innermost cause's evidence; none recorded.
        evidence: null,
      },
      // Additive (cr-diagnosis-finds-the-cause 2.2): the record ran no session here.
      attempt: null,
      workflow: {
        workflowId: `cr-${CR}`,
        source: 'projection',
        generation: 0,
        seq: 1,
        updatedAt: T,
        status: 'blocked',
        currentActivityType: 'solution_architect',
        paused: false,
        problem: 'Activity task failed',
        // 6.4: the engine's pending activity; none is pending here.
        pendingActivity: null,
      },
      parkSuggestion: { status: 'none' },
      redoRequests: [],
      prUrl: null,
      // cr-assist-tool-limits Phase 4: the projection beside the live workflow's own state.
      freshness: {
        projected: { generation: 0, seq: 1 },
        live: { generation: 0, seq: 1 },
        behind: false,
        projectedAt: T,
        read: 'read',
      },
    });
    expect(redo).toMatchObject({
      target: { scope: 'cr', stepIndex: 2, phaseId: null, label: 'Solution Architect' },
    });
    expect(crNowOf(result)).toEqual([
      '── rogo cr-now · local · CR-1 ──',
      'CR-1        Stuck',
      'repository  Test Repository',
      'status      blocked',
      'state       stuck',
      'step        solution architect',
      'since       <minute>',
      'says        failed at solution architect (attempt 3)',
      'waits on    step_failed · solution_architect',
      'next        act (also next_actions)',
      'pr          —',
      'errors      —',
      `open        https://web/change-requests/${CR}`,
      'read at     <minute> · api abc1234',
      '── end ──',
    ]);
  });

  it('parked at an exhausted gate: stuck, gate_parked, the problem overridable', async () => {
    const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
    const cr = await getChangeRequestService().create({
      repositoryId: REPOSITORY,
      title: 'Parked',
      requirements: 'test',
    });
    await getChangeRequestService().recordDefinition(cr.id, {
      ...definition,
      hash: hashDefinitions(definition),
    });
    const gateRow = definition.cr.steps.find((row) => row.stepIndex === 3);
    if (gateRow?.kind !== 'gate_cycle') throw new Error('design gate missing');
    const key = `cr/${gateRow.id}`;
    const [record] = await getActivityRecordRepository().insertMany([
      {
        changeRequestId: cr.id,
        phaseId: null,
        activityType: 'design_review_l2',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 1,
        inputData: { stepKey: `${gateRow.id}--design_review_l2/cycle-3` },
        outputData: {
          shape: 'review_decision',
          decision: 'rejected',
          comments: 'a finding',
          summary: 'a finding',
        },
        errorMessage: null,
        correlationId: 'corr',
        startedAt: new Date(),
        completedAt: new Date(),
      },
    ]);
    if (record === undefined) throw new Error('no record');
    const reason = await getCrEvidence().save({
      changeRequestId: cr.id,
      generation: 0,
      key: 'reason',
      kind: 'event',
      payload: { reason: 'round three exhausted' },
    });
    const state: CrProgressState = createCrState({
      crId: cr.id,
      definitionHash: hashDefinitions(definition),
    });
    state.seq = 1;
    for (const row of definition.cr.steps)
      state.steps[`cr/${row.id}`] = {
        stepIndex: row.stepIndex,
        kind: row.kind,
        statusOnEntry: row.config.statusOnEntry ?? 'design',
        activityType: row.kind === 'activity' ? row.activityType : null,
        status: 'pending',
        cycle: 0,
      };
    // eslint-disable-next-line security/detect-object-injection -- the definition's own key
    const step = state.steps[key];
    if (step === undefined) throw new Error('gate step missing');
    step.status = 'blocked';
    step.cycle = 3;
    state.position = {
      ...state.position,
      crStepKey: key,
      crStepIndex: 3,
      activityType: 'design_review_l2',
      cycle: 3,
      gateAt: 'exhausted',
    };
    const gate: CrProgressGate = {
      cycle: 3,
      at: 'exhausted',
      reviewRounds: 3,
      checkFailures: 0,
      roundAllowance: 3,
      checkAllowance: 5,
      decisions: {
        design_review_l2: { recordId: record.id, verdict: 'rejected', status: 'success' },
      },
      failedListRef: null,
      escalationPublished: true,
      mustFixOutstanding: true,
      noVerdictRef: null,
      producerPanelSeats: [],
      outcome: 'exhausted',
      overrideRef: null,
    };
    // eslint-disable-next-line security/detect-object-injection -- the definition's own key
    state.gates[key] = gate;
    state.park = {
      id: 'park-round-three',
      kind: 'exhausted',
      cause: { kind: 'work', code: 'exhausted' },
      reasonRef: { kind: 'event', id: reason.id },
      stepKey: key,
      cycle: 3,
      since: '2026-10-23T12:00:00.000Z',
      allowedInputs: ['grant_rounds', 'override', 'redo'],
      sourceRef: null,
    };
    // The round-three review, placed where it ran (one-cr-store 8.4).
    placeFixtureAttempts(h.store, state, [{ key, recordId: record.id, cycle: 3 }]);
    await getCrStateProjection().project(state, 'corr');
    await makeRedoable(h.store, cr.id);

    const result = await explained(cr.id);
    const body = wire(result) as Record<string, unknown>;
    const cause = {
      kind: 'gate_parked',
      identity: {
        activityType: 'design_review_l2',
        phase: null,
        producer: 'solution_architect',
        phaseId: null,
        gateLabel: 'Design review',
        cycle: 3,
      },
      key: `${CR}:gate_parked:activityType=design_review_l2|cycle=3|gateLabel=Design review|phase=-|phaseId=-|producer=solution_architect`,
    };
    const factsSays = 'CR-1 is parked: the Design review gate ran out of rounds after round 3.';
    // The park's primary offer, every offer beside it (_plans/next-actions.md 4.5).
    const nextAction = expect.objectContaining({
      tool: 'act',
      also: ['next_actions'],
      link: null,
      says: 'Grant review rounds and continue: Gives the gate more review rounds and goes on with its existing findings. Send it with act (kind grant_rounds). Or: Accept as it stands, Redo from Solution Architect.',
      offers: [
        expect.objectContaining({ kind: 'grant_rounds', primary: true }),
        expect.objectContaining({ kind: 'override' }),
        expect.objectContaining({ kind: 'redo' }),
      ],
    });
    expect(body['facts']).toEqual({
      changeRequestId: CR,
      displayNumber: 'CR-1',
      status: 'blocked',
      // An exhausted gate reads `stuck`, not `yours`, today.
      state: 'stuck',
      step: {
        activityType: 'design_review_l2',
        label: 'Design review',
        phase: null,
        cycle: { number: 3, of: 3 },
      },
      cause,
      says: factsSays,
      nextAction,
      since: T,
    });
    expect(body['changeRequest']).toEqual({
      id: CR,
      number: 1,
      displayNumber: 'CR-1',
      title: 'Parked',
      repositoryId: REPOSITORY,
      customerId: CUSTOMER,
      status: 'blocked',
      state: 'stuck',
      cause,
      says: factsSays,
      nextAction,
      since: T,
    });
    expect(body).toMatchObject({
      changeRequestId: CR,
      displayNumber: 'CR-1',
      title: 'Parked',
      status: 'blocked',
      parkSuggestion: { status: 'none' },
      redo: { target: { scope: 'cr', stepIndex: 3, phaseId: null, label: 'Design review' } },
      redoRequests: [],
      prUrl: null,
    });
    expect(body['says']).toBe(
      'CR-1 is parked: the Design review gate ran out of rounds after round 3. It parked at design_review_l2: round three exhausted. The workflow: round three exhausted.',
    );
    expect(body['problem']).toEqual({
      kind: 'blocked',
      reason: 'round three exhausted',
      activityType: 'design_review_l2',
      phaseId: null,
      activityRecordId: record.id,
      overridable: true,
      at: T,
      // 6.4: an exhausted gate is no failed call — no failure facts.
      failureKind: null,
      failureType: null,
      timeoutType: null,
      // Additive (cr-diagnosis-finds-the-cause 2.3): no cause chain recorded.
      causeChain: null,
      // run-logging-and-error-handling 2.11: the innermost cause's evidence; none recorded.
      evidence: null,
    });
    expect(body['workflow']).toEqual({
      workflowId: `cr-${cr.id}`,
      source: 'projection',
      generation: 0,
      seq: 1,
      updatedAt: T,
      status: 'blocked',
      currentActivityType: 'design_review_l2',
      paused: false,
      problem: 'round three exhausted',
      // 6.4: the engine's pending activity; none is pending here.
      pendingActivity: null,
    });
    expect(crNowOf(result)).toEqual([
      '── rogo cr-now · local · CR-1 ──',
      'CR-1        Parked',
      'repository  Test Repository',
      'status      blocked',
      'state       stuck',
      'step        Design review (cycle 3 of 3)',
      'since       <minute>',
      'says        parked at Design review after cycle 3',
      'waits on    gate_parked · design_review_l2 · cycle 3',
      'next        act (also next_actions)',
      'pr          —',
      'errors      —',
      `open        https://web/change-requests/${CR}`,
      'read at     <minute> · api abc1234',
      '── end ──',
    ]);
  });

  it('a running change request: moving, no cause, no problem, nothing to call', async () => {
    const cr = await seedChangeRequest(h, { title: 'Moving', status: 'design' });
    const result = await explained(cr.id);
    const facts = {
      changeRequestId: CR,
      displayNumber: 'CR-1',
      status: 'design',
      state: 'moving',
      step: { activityType: null, label: 'Design', phase: null, cycle: null },
      cause: null,
      says: 'CR-1 is moving at Design.',
      nextAction: { tool: null, also: [], link: null, says: 'Nothing to do; it runs.', offers: [] },
      since: T,
    };
    expect(wire(result)).toEqual({
      says: 'CR-1 is moving at Design.',
      changeRequestId: CR,
      displayNumber: 'CR-1',
      title: 'Moving',
      status: 'design',
      changeRequest: {
        id: CR,
        number: 1,
        displayNumber: 'CR-1',
        title: 'Moving',
        repositoryId: REPOSITORY,
        customerId: CUSTOMER,
        status: 'design',
        state: 'moving',
        cause: null,
        says: facts.says,
        nextAction: facts.nextAction,
        since: T,
      },
      facts,
      problem: null,
      // Additive (cr-diagnosis-finds-the-cause 2.2): no failed record, no attempt.
      attempt: null,
      workflow: {
        workflowId: `cr-${CR}`,
        source: 'projection',
        generation: 0,
        seq: 1,
        updatedAt: T,
        status: 'design',
        currentActivityType: null,
        paused: false,
        problem: null,
        // 6.4: the engine's pending activity; none is pending here.
        pendingActivity: null,
      },
      parkSuggestion: { status: 'none' },
      redo: null,
      redoRequests: [],
      prUrl: null,
      // cr-assist-tool-limits Phase 4: the projection beside the live workflow's own state.
      freshness: {
        projected: { generation: 0, seq: 1 },
        live: { generation: 0, seq: 1 },
        behind: false,
        projectedAt: T,
        read: 'read',
      },
    });
    expect(crNowOf(result)).toEqual([
      '── rogo cr-now · local · CR-1 ──',
      'CR-1        Moving',
      'repository  Test Repository',
      'status      design',
      'state       moving',
      'step        Design',
      'since       <minute>',
      'says        moving at Design',
      'waits on    —',
      'next        —',
      'pr          —',
      'errors      —',
      `open        https://web/change-requests/${CR}`,
      'read at     <minute> · api abc1234',
      '── end ──',
    ]);
  });
});

// ── cr_events and GET /change-requests/:id/events ──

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

// A large `data` (Phase 6.5 caps it in `cr_events`, never in the route).
const BIG = { output: 'x'.repeat(20_000), nested: { deep: [1, 2, 3] } };

async function seedEvents(): Promise<{ crId: string; times: string[] }> {
  const cr = await seedChangeRequest(h, { title: 'Events' });
  const now = Date.now();
  const at = [now - 3000, now - 2000, now - 1000].map((ms) => new Date(ms));
  const [a, b, c] = at as [Date, Date, Date];
  h.store.eventLog.push(
    eventRow(cr.id, 'ev-1', 'cr.state.changed', a, { fromStatus: 'draft', toStatus: 'design' }),
    eventRow(cr.id, 'ev-2', 'cr.activity.blocked', b, BIG),
    eventRow(cr.id, 'ev-3', 'cr.workflow.failed', c, { reason: 'Activity task failed' }),
    // Another change request's event is never returned.
    eventRow(randomUUID(), 'ev-x', 'cr.state.changed', b, {}),
  );
  return { crId: cr.id, times: at.map((d) => d.toISOString()) };
}

describe('cr_events, today', () => {
  it('every event, oldest first, as wire rows: its id and data over 4 KB cut (6.5), phaseId null', async () => {
    const { crId, times } = await seedEvents();
    const result = await crEvents(OPS, { changeRequestId: crId, limit: 100, turns: false });
    expect(crEventsResultSchema.parse(result)).toEqual(result);
    // 6.5: each event carries its id, and `data` over 4 KB is cut to its size and a preview.
    const big = JSON.stringify(BIG);
    expect(result).toEqual({
      says: `3 events, oldest first; the last is cr.workflow.failed at ${String(times[2])}. The data of 1 event is cut to its size and a preview: read one whole with its \`eventId\` and \`full: true\`.`,
      changeRequestId: crId,
      events: [
        {
          id: 'ev-1',
          type: 'cr.state.changed',
          correlationId: 'corr-ev-1',
          changeRequestId: crId,
          phaseId: null,
          occurredAt: times[0],
          data: { fromStatus: 'draft', toStatus: 'design' },
        },
        {
          id: 'ev-2',
          type: 'cr.activity.blocked',
          correlationId: 'corr-ev-2',
          changeRequestId: crId,
          phaseId: null,
          occurredAt: times[1],
          data: { truncated: Buffer.byteLength(big, 'utf8'), preview: big.slice(0, 1000) },
        },
        {
          id: 'ev-3',
          type: 'cr.workflow.failed',
          correlationId: 'corr-ev-3',
          changeRequestId: crId,
          phaseId: null,
          occurredAt: times[2],
          data: { reason: 'Activity task failed' },
        },
      ],
      turns: null,
      truncated: false,
    });
  });

  it('a full page is `truncated` and says to ask again from the last; `since` is inclusive', async () => {
    const { crId, times } = await seedEvents();
    const page = await crEvents(OPS, { changeRequestId: crId, limit: 2, turns: false });
    expect(page.events.map((e) => e.correlationId)).toEqual(['corr-ev-1', 'corr-ev-2']);
    expect(page.truncated).toBe(true);
    expect(page.says).toBe(
      // 6.5: the page's capped event is said.
      `2 events, oldest first; the last is cr.activity.blocked at ${String(times[1])}. More may follow: ask again with \`since\` the last one. The data of 1 event is cut to its size and a preview: read one whole with its \`eventId\` and \`full: true\`.`,
    );
    const after = await crEvents(OPS, {
      changeRequestId: crId,
      since: String(times[1]),
      limit: 2,
      turns: false,
    });
    // `since` the last one reads it again: the repository's `occurredAt >= since` (Prisma's
    // `createdAt >= since`).
    expect(after.events.map((e) => e.correlationId)).toEqual(['corr-ev-2', 'corr-ev-3']);
    expect(after.truncated).toBe(true);
  });

  it('no events: says so', async () => {
    const cr = await seedChangeRequest(h, { title: 'Quiet' });
    expect(await crEvents(OPS, { changeRequestId: cr.id, limit: 100, turns: false })).toEqual({
      says: 'No events in the replay window.',
      changeRequestId: cr.id,
      events: [],
      turns: null,
      truncated: false,
    });
  });
});

describe('GET /api/change-requests/:id/events, today', () => {
  it('`{ data: [...] }`: the same wire rows as cr_events, data whole, no id', async () => {
    const { crId, times } = await seedEvents();
    const since = new Date(Date.now() - 60_000).toISOString();
    const res = await request(h.app).get(
      `/api/change-requests/${crId}/events?since=${encodeURIComponent(since)}`,
    );
    expect(res.status).toBe(200);
    expect(Object.keys(res.body as object)).toEqual(['data']);
    // 6.5: cr_events adds each event's id and caps its data; the route does neither — its rows
    // are cr_events' with the id taken off and the data whole.
    const tool = await crEvents(OPS, { changeRequestId: crId, since, limit: 100, turns: false });
    expect(res.body.data.map((e: Record<string, unknown>) => e['correlationId'])).toEqual(
      tool.events.map((e) => e.correlationId),
    );
    expect((res.body.data as Record<string, unknown>[]).map((e) => Object.keys(e))).toEqual(
      Array.from({ length: 3 }, () => [
        'type',
        'correlationId',
        'changeRequestId',
        'phaseId',
        'occurredAt',
        'data',
      ]),
    );
    expect(res.body.data[1]).toEqual({
      type: 'cr.activity.blocked',
      correlationId: 'corr-ev-2',
      changeRequestId: crId,
      phaseId: null,
      occurredAt: times[1],
      data: BIG,
    });
  });

  it('`limit` cuts the page oldest first; over 1000 is refused', async () => {
    const { crId } = await seedEvents();
    const since = encodeURIComponent(new Date(Date.now() - 60_000).toISOString());
    const one = await request(h.app).get(
      `/api/change-requests/${crId}/events?since=${since}&limit=1`,
    );
    expect(one.status).toBe(200);
    expect((one.body.data as { correlationId: string }[]).map((e) => e.correlationId)).toEqual([
      'corr-ev-1',
    ]);
    const over = await request(h.app).get(
      `/api/change-requests/${crId}/events?since=${since}&limit=1001`,
    );
    expect(over.status).toBe(400);
  });
});

// ── cr_logs (diagnostics.ts through the read tool) ──
//
// Phase 6.1 removed the refusal of a change request with no correlation ids and widened the match
// to the CR id / workflow id; 6.2 moved the level filter into LogQL (Loki applies it before its
// limit; the adapter keeps whatever Loki answers). The cases they changed say so; the rest are as
// before.

const LINE_API = '{"service":"api","level":"warn","correlationId":"corr-api","msg":"slow"}';
const LINE_WORKER =
  '{"service":"worker","level":"error","correlationId":"corr-worker","msg":"activity.failed"}';

function seedRecord(crId: string, correlationId: string | null): void {
  const now = new Date();
  h.store.activityRecords.set(`ar-${String(correlationId)}`, {
    id: `ar-${String(correlationId)}`,
    changeRequestId: crId,
    phaseId: null,
    activityType: 'developer',
    agentId: null,
    status: 'failed',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: 'Activity task failed',
    correlationId,
    startedAt: now,
    completedAt: now,
    createdAt: now,
    updatedAt: now,
  });
}

describe('cr_logs, today', () => {
  // 6.1: was "unavailable, and the store is never asked".
  it('no correlation ids: the lines naming the CR or its workflow id, read', async () => {
    const cr = await seedChangeRequest(h, { title: 'No ids' });
    seedRecord(cr.id, null);
    const logs = getCrLogSource() as FakeCrLogSource;
    const server = `{"level":"warn","msg":"Blob data size exceeds the warning limit.","wf-id":"cr-${cr.id}"}`;
    logs.add(`cr-${cr.id}`, server);
    const result = await crLogs(OPS, { changeRequestId: cr.id, limit: 200 });
    expect(crLogsResultSchema.parse(result)).toEqual(result);
    expect(wire(result)).toEqual({
      // 6.1: the lines match the CR id and its workflow id beside its correlation ids.
      says: `1 warn or error line matching the change request, its workflow or 0 correlation ids, ${T} to ${T}.`,
      changeRequestId: cr.id,
      status: 'ok',
      reason: null,
      correlationIds: [],
      correlationIdsOmitted: 0,
      from: T,
      to: T,
      windowCappedBy: null,
      lines: [server],
      shortenedLines: 0,
      // Additive (cr-diagnosis-finds-the-cause 3.3): the lines read, grouped, newest first.
      groups: [
        {
          service: 'temporal',
          level: 'warn',
          message: 'Blob data size exceeds the warning limit.',
          errType: null,
          errMessage: null,
          detail: null,
          count: 1,
          first: null,
          last: null,
          sample: server,
        },
      ],
      groupsFolded: 0,
      groupsOmitted: 0,
      attemptRecordId: null,
      // cr-assist-tool-limits 2.3: where to read on; null when nothing is left.
      next: null,
    });
    expect(logs.queries).toEqual([
      expect.objectContaining({
        changeRequestId: cr.id,
        workflowId: `cr-${cr.id}`,
        correlationIds: [],
      }),
    ]);
  });

  // 6.1: a line naming the CR by id is found too (was: not found).
  it('the lines of its records’ and events’ correlation ids and of its id, in the default window', async () => {
    const cr = await seedChangeRequest(h, { title: 'Logged' });
    seedRecord(cr.id, 'corr-worker');
    h.store.eventLog.push(
      eventRow(cr.id, 'api', 'cr.state.changed', new Date(), { toStatus: 'design' }),
    );
    const logs = getCrLogSource() as FakeCrLogSource;
    logs
      .add('corr-worker', LINE_WORKER)
      .add('corr-api', LINE_API)
      .add(cr.id, `{"level":"error","changeRequestId":"${cr.id}","msg":"by id"}`)
      // A line naming neither the CR nor one of its correlation ids is not found.
      .add('corr-other', '{"level":"error","msg":"another request"}');
    const result = await crLogs(OPS, { changeRequestId: cr.id, limit: 200 });
    expect(crLogsResultSchema.parse(result)).toEqual(result);
    expect(wire(result)).toEqual({
      // 6.1: the lines match the CR id and its workflow id beside its correlation ids.
      says: `3 warn or error lines matching the change request, its workflow or 2 correlation ids, ${T} to ${T}.`,
      changeRequestId: cr.id,
      status: 'ok',
      reason: null,
      // The records' ids first, then the events'.
      correlationIds: ['corr-worker', 'corr-api'],
      correlationIdsOmitted: 0,
      from: T,
      to: T,
      windowCappedBy: null,
      // The fake answers the CR id's lines first, then the correlation ids' in order.
      lines: [
        `{"level":"error","changeRequestId":"${cr.id}","msg":"by id"}`,
        LINE_WORKER,
        LINE_API,
      ],
      shortenedLines: 0,
      // Additive (cr-diagnosis-finds-the-cause 3.3): the lines read, grouped, newest first.
      groups: [
        {
          service: 'api',
          level: 'warn',
          message: 'slow',
          errType: null,
          errMessage: null,
          detail: null,
          count: 1,
          first: null,
          last: null,
          sample: LINE_API,
        },
        {
          service: 'worker',
          level: 'error',
          message: 'activity.failed',
          errType: null,
          errMessage: null,
          detail: null,
          count: 1,
          first: null,
          last: null,
          sample: LINE_WORKER,
        },
        {
          service: 'unknown',
          level: 'error',
          message: 'by id',
          errType: null,
          errMessage: null,
          detail: null,
          count: 1,
          first: null,
          last: null,
          sample: `{"level":"error","changeRequestId":"${cr.id}","msg":"by id"}`,
        },
      ],
      groupsFolded: 0,
      groupsOmitted: 0,
      attemptRecordId: null,
      // cr-assist-tool-limits 2.3: where to read on; null when nothing is left.
      next: null,
    });
    const [query] = logs.queries;
    // No sinceMinutes and an attempt started now: the window is the last hour.
    expect((query?.to.getTime() ?? 0) - (query?.from.getTime() ?? 0)).toBe(3_600_000);
    expect(query).toMatchObject({ correlationIds: ['corr-worker', 'corr-api'], limit: 200 });
  });

  it('more than `limit` lines: truncated, and said', async () => {
    const cr = await seedChangeRequest(h, { title: 'Chatty' });
    seedRecord(cr.id, 'corr-worker');
    (getCrLogSource() as FakeCrLogSource).add('corr-worker', LINE_WORKER, LINE_WORKER, LINE_WORKER);
    const result = await crLogs(OPS, { changeRequestId: cr.id, limit: 2 });
    expect(wire(result)).toMatchObject({
      // 6.1: the lines match the CR id and its workflow id beside its correlation ids.
      says: `2 warn or error lines matching the change request, its workflow or 1 correlation id, ${T} to ${T}. More matched; the first 2 are returned.`,
      status: 'truncated',
      lines: [LINE_WORKER, LINE_WORKER],
    });
  });

  it('the store unavailable: its reason, said', async () => {
    const cr = await seedChangeRequest(h, { title: 'Dark' });
    seedRecord(cr.id, 'corr-worker');
    (getCrLogSource() as FakeCrLogSource).unavailable('LOKI_URL is not set');
    expect(await crLogs(OPS, { changeRequestId: cr.id, limit: 200 })).toMatchObject({
      says: 'Its logs could not be read: LOKI_URL is not set.',
      status: 'unavailable',
      reason: 'LOKI_URL is not set',
      lines: [],
    });
  });

  // 6.1 / 6.2: was a correlationId label match with the level filtered after the read, which
  // dropped the SDK's and the Temporal server's lines. Loki now filters level and ids; the adapter
  // returns what it answers — here the real shapes of a pino, an SDK and a server line.
  it('through the production adapter (Loki): the CR id, workflow id and correlation ids, warn+ in LogQL', async () => {
    const cr = await seedChangeRequest(h, { title: 'Loki' });
    seedRecord(cr.id, 'corr-worker');
    const sdk = `{"level":"warn","sdkComponent":"workflow","workflowId":"cr-${cr.id}","changeRequestId":"${cr.id}","msg":"step.call.failed"}`;
    const server = `{"level":"warn","msg":"Blob data size exceeds the warning limit.","service":"frontend","wf-id":"cr-${cr.id}"}`;
    const asked: string[] = [];
    const loki = new LokiRunLogSource({
      url: 'https://loki.test',
      fetch: (input) => {
        asked.push(
          new URL(input instanceof Request ? input.url : input).searchParams.get('query') ?? '',
        );
        return Promise.resolve(
          Response.json({
            data: {
              result: [
                {
                  values: [
                    ['1', LINE_WORKER],
                    ['3', server],
                  ],
                },
                { values: [['2', sdk]] },
              ],
            },
          }),
        );
      },
    });
    // As `wiring.ts` registers it.
    registerCrLogSource({
      lines: (query) => loki.warnAndErrorLines(query),
      retentionMs: () => Promise.resolve(72 * 3_600_000),
    });
    const result = await crLogs(OPS, { changeRequestId: cr.id, limit: 200 });
    expect(result).toMatchObject({ status: 'ok', lines: [LINE_WORKER, sdk, server] });
    expect(asked).toEqual([
      `{stack="rogo", level=~"warn|error|fatal|dpanic|panic|40|50|60"} |~ \`${cr.id}|cr-${cr.id}|corr-worker\``,
    ]);
  });
});
