/* eslint-disable security/detect-object-injection -- Fixture keys are derived from a known frozen definition. */
import type { CrProgressGate, CrProgressState } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { projectedParkEvent } from '../../src/change-requests/core/decide/park-triage/history.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { readCrStateView } from '../../src/change-requests/core/pipeline/read-cr-state-view.js';
import { getActivityRecordRepository } from '../../src/change-requests/core/ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getCrControlInputs } from '../../src/change-requests/core/ports/CrControlInputs.port.js';
import { getCrEvidence } from '../../src/change-requests/core/ports/CrEvidence.port.js';
import { getCrSnapshotService } from '../../src/change-requests/core/ports/CrSnapshotService.port.js';
import { getCrStateProjection } from '../../src/change-requests/core/ports/CrStateProjection.port.js';
import { getPipelineView } from '../../src/change-requests/core/ports/PipelineView.port.js';
import { createCrState } from '../../src/change-requests/core/state/index.js';
import { getWorkflowEngine } from '../../src/shared/core/ports/WorkflowEngine.port.js';
import { placeFixtureAttempts } from '../_helpers/projected-cr-fixture.js';
import { EVERYONE } from '../_helpers/tool-call.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

let harness: TestHarness;
const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
async function fixture() {
  const cr = await getChangeRequestService().create({
    repositoryId: TEST_IDS.repositoryId,
    title: 'projected reader',
    requirements: 'test',
  });
  await getChangeRequestService().recordDefinition(cr.id, {
    ...definition,
    hash: hashDefinitions(definition),
  });
  const gateRow = definition.cr.steps.find((row) => row.stepIndex === 3);
  if (gateRow?.kind !== 'gate_cycle') throw new Error('design gate missing');
  const key = `cr/${gateRow.id}`;
  const records = await getActivityRecordRepository().insertMany([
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
        comments: 'actual finding',
        summary: 'actual finding',
      },
      errorMessage: null,
      correlationId: 'corr',
      startedAt: new Date(),
      completedAt: new Date(),
    },
    {
      changeRequestId: cr.id,
      phaseId: null,
      activityType: 'cr_closer',
      agentId: null,
      status: 'in_progress',
      attemptNumber: 1,
      maxAttempts: 1,
      inputData: { stepKey: 'default-cr-13--cr_closer/cycle-9' },
      outputData: { shape: 'system_result', prUrl: 'https://example.com/wrong-pr', merged: true },
      errorMessage: 'misleading newer record',
      correlationId: 'wrong',
      startedAt: new Date(),
      completedAt: null,
    },
  ]);
  const record = records[0];
  if (record === undefined) throw new Error('fixture record missing');
  const reason = await getCrEvidence().save({
    changeRequestId: cr.id,
    generation: 0,
    key: 'reason',
    kind: 'event',
    payload: { reason: 'projected round three exhausted' },
  });
  const state = createCrState({ crId: cr.id, definitionHash: hashDefinitions(definition) });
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
    checkFailures: 1,
    roundAllowance: 7,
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
  state.delivery.pr = { url: 'https://example.com/actual-pr', number: 7 };
  // The gate's round-three review, placed where it ran (one-cr-store 8.4).
  placeFixtureAttempts(harness.store, state, [{ key, recordId: record.id, cycle: 3 }]);
  await getCrStateProjection().project(state, 'corr');
  return { cr, key, state, record };
}

beforeEach(() => {
  harness = buildTestApp();
});
afterEach(() => {
  vi.restoreAllMocks();
  resetAllPorts();
});
describe('projection-backed current readers', () => {
  it('snapshot, workflow status and dashboard agree despite misleading records and a Temporal outage', async () => {
    const f = await fixture();
    vi.spyOn(getWorkflowEngine(), 'health').mockRejectedValue(new Error('Temporal unavailable'));
    const view = await readCrStateView(f.cr.id);
    const snapshot = await getCrSnapshotService().getSnapshot(f.cr.id, null);
    const rows = await getPipelineView().inFlight({
      repositoryIds: [TEST_IDS.repositoryId],
      doneSince: new Date(0),
    });
    expect(view).toMatchObject({
      status: 'blocked',
      currentStepIndex: 3,
      errorMessage: 'projected round three exhausted',
      parkedGate: { activityRecordIds: [f.record.id] },
    });
    expect(snapshot).toMatchObject({
      projection: { generation: 0, seq: 1 },
      changeRequest: { status: 'blocked', prUrl: 'https://example.com/actual-pr' },
      problem: { reason: 'projected round three exhausted', activityRecordId: f.record.id },
      parkedGate: { producer: 'solution_architect' },
    });
    expect(rows.find((row) => row.id === f.cr.id)).toMatchObject({
      projection: { generation: 0, seq: 1, updatedAt: snapshot?.projection.updatedAt },
      station: 'design_review',
      step: { activityType: 'design_review_l2', cycle: { number: 3, of: 7 } },
      attention: { kind: 'gate_parked' },
    });
    expect(snapshot?.gateBudgets).toContainEqual({
      stepId: f.key.slice(3),
      stepKey: f.key,
      maxCycles: 7,
      physicalCycle: 3,
      reviewRounds: 3,
      checkFailures: 1,
      baseRoundAllowance: null,
      roundAllowance: 7,
      checkAllowance: 5,
      exhaustedBudget: null,
      exhaustedResumeAt: null,
    });
    expect(snapshot?.problem?.reviews.map((review) => review.activityRecordId)).toEqual([
      f.record.id,
    ]);
  });
  it('a person wait at a gate cannot become a review override problem', async () => {
    const f = await fixture();
    const next = structuredClone(f.state);
    if (next.park === null) throw new Error('fixture park missing');
    next.seq += 1;
    next.park.kind = 'verdict_wait';
    next.park.cause = { kind: 'person', code: 'verdict' };
    next.park.allowedInputs = ['verdict', 'redo', 'cancel'];
    await getCrStateProjection().project(next, 'corr');
    const snapshot = await getCrSnapshotService().getSnapshot(f.cr.id, null);
    expect(snapshot?.parkedGate).toBeNull();
    expect(snapshot?.problem).toBeNull();
  });
  it('the current records are the attempts placed in the step, never a newer unplaced record', async () => {
    const f = await fixture();
    const view = await readCrStateView(f.cr.id);
    expect(view?.currentRecordIds).toEqual([f.record.id]);
    expect(view?.state.gates[f.key]?.recordIds).toEqual([f.record.id]);
    expect(view?.state.park?.recordIds).toEqual([f.record.id]);
  });
  it('a released stop uses the referenced control receipt time and actor', async () => {
    const f = await fixture();
    const release = await getCrControlInputs().create({
      changeRequestId: f.cr.id,
      input: {
        id: 'release-control',
        kind: 'stop_release',
        epoch: 1,
        source: { kind: 'control', id: 'release-control' },
        generation: 0,
        parkId: 'stop-park',
        position: { stepKey: f.key, cycle: 1, seq: 1 },
      },
      data: { by: 'person-7' },
    });
    const row = definition.cr.steps.find(
      (candidate) => candidate.kind === 'activity' && candidate.activityType === 'detailed_design',
    );
    if (row === undefined) throw new Error('detailed design missing');
    const next = structuredClone(f.state);
    next.seq += 1;
    next.park = null;
    next.control.stop = {
      at: `cr/${row.id}`,
      passed: true,
      epoch: 1,
      releaseRef: { kind: 'control', id: release.input.id },
    };
    await getCrStateProjection().project(next, 'corr');
    const snapshot = await getCrSnapshotService().getSnapshot(f.cr.id, null);
    expect(snapshot?.stop).toEqual({
      after: 'detailed_design',
      stoppedAt: null,
      releasedAt: release.createdAt,
      releasedBy: 'person-7',
      source: { kind: 'unknown' },
    });
  });
  it('gateway summaries use the checkpoint and keep the separate metadata update time', async () => {
    const f = await fixture();
    const row = harness.store.changeRequests.get(f.cr.id);
    if (row === undefined) throw new Error('missing fixture CR');
    harness.store.changeRequests.set(f.cr.id, {
      ...row,
      status: 'completed',
      prUrl: 'https://example.com/wrong-pr',
      updatedAt: new Date('2026-10-22T00:00:00Z'),
    });
    const [summary] = await harness.changeRequestGateway.summaries([f.cr.id], EVERYONE);
    expect(summary).toMatchObject({
      status: 'blocked',
      prUrl: 'https://example.com/actual-pr',
      completedAt: null,
      updatedAt: '2026-10-22T00:00:00.000Z',
      projection: { generation: 0, seq: 1 },
    });
  });
  it('gateway summaries name the stage of the activity it is at, and none outside a level', async () => {
    const f = await fixture();
    const stageAt = async (activityType: string | null) => {
      const view = await readCrStateView(f.cr.id);
      if (view === null) throw new Error('missing fixture view');
      const next = structuredClone(view.state);
      next.seq += 1;
      next.position = { ...next.position, activityType };
      await getCrStateProjection().project(next, 'corr');
      const [summary] = await harness.changeRequestGateway.summaries([f.cr.id], EVERYONE);
      return summary?.stage;
    };
    const [first] = await harness.changeRequestGateway.summaries([f.cr.id], EVERYONE);
    expect(first?.stage).toBe('architect');
    expect(await stageAt('detailed_design')).toBe('design');
    expect(await stageAt('plan_review_l2')).toBe('design');
    expect(await stageAt('developer')).toBe('code');
    expect(await stageAt('code_review_l1')).toBe('code');
    expect(await stageAt('cr_closer')).toBeNull();
    expect(await stageAt(null)).toBeNull();
  });
  it('completed predecessor facts use only the referenced merge record', async () => {
    const f = await fixture();
    const [merge] = await getActivityRecordRepository().insertMany([
      {
        changeRequestId: f.cr.id,
        phaseId: null,
        activityType: 'cr_closer',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 1,
        inputData: {},
        outputData: { mergeSha: 'a'.repeat(40), merged: true },
        errorMessage: null,
        correlationId: 'corr',
        startedAt: new Date(),
        completedAt: new Date(),
      },
      {
        changeRequestId: f.cr.id,
        phaseId: null,
        activityType: 'cr_closer',
        agentId: null,
        status: 'success',
        attemptNumber: 1,
        maxAttempts: 1,
        inputData: {},
        outputData: { mergeSha: 'b'.repeat(40), merged: true },
        errorMessage: null,
        correlationId: 'corr',
        startedAt: new Date(),
        completedAt: new Date(),
      },
    ]);
    if (merge === undefined) throw new Error('merge fixture missing');
    const next = structuredClone(f.state);
    next.seq += 1;
    next.park = null;
    next.lifecycle = {
      kind: 'terminal',
      outcome: 'completed',
      at: '2026-10-23T13:00:00.000Z',
      evidenceRefs: [],
      retiredParkRef: null,
    };
    next.delivery.mergeRecordRef = { kind: 'activity_record', id: merge.id };
    await getCrStateProjection().project(next, 'corr');
    const facts = await harness.changeRequestGateway.completedFacts([f.cr.id], EVERYONE);
    expect(facts.get(f.cr.id)).toMatchObject({
      mergeSha: 'a'.repeat(40),
      prUrl: 'https://example.com/actual-pr',
    });
  });
  it('historical closer parks retain the preceding producer as their redo owner', async () => {
    const f = await fixture();
    const row = definition.phase.steps.find(
      (candidate) => candidate.kind === 'activity' && candidate.activityType === 'phase_closer',
    );
    const child = definition.cr.steps.find((candidate) => candidate.kind === 'child_workflow');
    if (row === undefined || child === undefined) throw new Error('phase definition missing');
    const reason = await getCrEvidence().save({
      changeRequestId: f.cr.id,
      generation: 0,
      key: 'closer-reason',
      kind: 'event',
      payload: {
        reason: 'steps blocked: S1',
        closer: {
          activityRecordId: f.record.id,
          statusesReadable: true,
          steps: [{ step: 'S1', status: 'blocked', note: 'person acceptance needed' }],
        },
      },
    });
    const next = structuredClone(f.state);
    const key = `phase:phase-1/${row.id}`;
    next.seq += 1;
    next.phases = [
      { id: 'phase-1', number: 1, name: 'Phase 1', description: null, status: 'blocked' },
    ];
    next.steps[key] = {
      stepIndex: row.stepIndex,
      kind: row.kind,
      activityType: 'phase_closer',
      statusOnEntry: 'implementation',
      status: 'blocked',
      cycle: 1,
    };
    next.position = {
      ...next.position,
      crStepKey: `cr/${child.id}`,
      crStepIndex: child.stepIndex,
      phaseId: 'phase-1',
      phaseIndex: 0,
      phaseStepKey: key,
      phaseStepIndex: row.stepIndex,
      activityType: 'phase_closer',
      cycle: 1,
      gateAt: null,
    };
    next.park = {
      id: 'closer-park',
      kind: 'closer',
      cause: { kind: 'work', code: 'closer' },
      reasonRef: { kind: 'event', id: reason.id },
      stepKey: key,
      cycle: 1,
      since: '2026-10-23T13:00:00.000Z',
      allowedInputs: ['override', 'redo', 'cancel'],
      sourceRef: null,
    };
    await getCrStateProjection().project(next, 'corr');
    const event = harness.store.eventLog.find(
      (candidate) => candidate.eventType === 'cr.state.changed' && candidate.eventData['seq'] === 2,
    );
    if (event === undefined) throw new Error('projection event missing');
    expect((await readCrStateView(f.cr.id))?.parkedGate?.producer).toBe('developer');
    expect((await projectedParkEvent(event))?.eventData['gate']).toMatchObject({
      producer: 'developer',
    });
  });
  it('later checkpoints do not reset the current manual pause interval', async () => {
    const f = await fixture();
    const next = structuredClone(f.state);
    next.seq += 1;
    next.control.paused = true;
    next.control.pausedSince = '2026-10-23T11:00:00.000Z';
    await getCrStateProjection().project(next, 'corr');
    const later = structuredClone(next);
    later.seq += 1;
    later.correlationId = 'later-checkpoint';
    await getCrStateProjection().project(later, 'corr');
    const rows = await getPipelineView().inFlight({
      repositoryIds: [TEST_IDS.repositoryId],
      doneSince: new Date(0),
    });
    expect(rows.find((row) => row.id === f.cr.id)).toMatchObject({
      status: 'paused',
      since: '2026-10-23T11:00:00.000Z',
      projection: { seq: 3 },
    });
  });
  it('current park never comes from a newer or older event', async () => {
    const f = await fixture();
    harness.store.eventLog.push({
      id: 'misleading',
      eventType: 'cr.blocked',
      changeRequestId: f.cr.id,
      correlationId: 'wrong',
      occurredAt: new Date('2099-01-01'),
      entityType: 'change_request',
      entityId: f.cr.id,
      eventData: { reason: 'wrong event', stepIndex: 13, activityType: 'cr_closer' },
      createdAt: new Date('2099-01-01'),
    });
    expect((await readCrStateView(f.cr.id))?.park).toMatchObject({
      eventId: 'park-round-three',
      reason: 'projected round three exhausted',
      stepIndex: 3,
    });
  });
  it('a step, its gate and its park read their records from the attempts placed in their round', async () => {
    const f = await fixture();
    const later = (
      await getActivityRecordRepository().insertMany([
        {
          changeRequestId: f.cr.id,
          phaseId: null,
          activityType: 'design_review_l1',
          agentId: null,
          status: 'failed',
          attemptNumber: 1,
          maxAttempts: 1,
          inputData: { stepKey: 'default-cr-3--design_review_l1/cycle-3' },
          outputData: null,
          errorMessage: 'the reviewer failed',
          correlationId: 'corr',
          startedAt: new Date(),
          completedAt: new Date(),
        },
      ])
    )[0];
    if (later === undefined) throw new Error('fixture record missing');
    const next = structuredClone(f.state);
    next.seq += 1;
    placeFixtureAttempts(harness.store, next, [{ key: f.key, recordId: later.id, cycle: 3 }]);
    await getCrStateProjection().project(next, 'corr');
    const view = await readCrStateView(f.cr.id);
    // The round's attempts, oldest first; the park names the one that failed.
    expect(view?.state.steps[f.key]?.recordIds).toEqual([f.record.id, later.id]);
    expect(view?.state.gates[f.key]?.recordIds).toEqual([f.record.id, later.id]);
    expect(view?.state.park?.recordIds).toEqual([later.id]);
    expect(view?.currentRecordIds).toEqual([f.record.id, later.id]);
    expect(view?.parkedGate?.activityRecordIds).toEqual([f.record.id, later.id]);
  });
  it('closed failure retains its terminal reason and retires its actionable park', async () => {
    const f = await fixture();
    const evidence = await getCrEvidence().save({
      changeRequestId: f.cr.id,
      generation: 0,
      key: 'terminal',
      kind: 'event',
      payload: { reason: 'terminal reason' },
    });
    const next: CrProgressState = {
      ...f.state,
      seq: 2,
      park: null,
      lifecycle: {
        kind: 'terminal',
        outcome: 'failed',
        at: '2026-10-23T12:01:00.000Z',
        evidenceRefs: [{ kind: 'event', id: evidence.id }],
        retiredParkRef: { kind: 'event', id: evidence.id },
      },
    };
    await getCrStateProjection().project(next, 'corr');
    const snapshot = await getCrSnapshotService().getSnapshot(f.cr.id, null);
    expect(snapshot).toMatchObject({
      projection: { seq: 2 },
      changeRequest: { status: 'failed' },
      parkedGate: null,
      problem: { kind: 'failed', reason: 'terminal reason', at: '2026-10-23T12:01:00.000Z' },
    });
  });
  it('missing projection is explicit, with no current-state reconstruction', async () => {
    const f = await fixture();
    harness.store.crProjections.delete(f.cr.id);
    await expect(getCrSnapshotService().getSnapshot(f.cr.id, null)).rejects.toThrow(
      'no durable state projection',
    );
  });
});
