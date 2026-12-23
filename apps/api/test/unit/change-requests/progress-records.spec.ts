/* eslint-disable security/detect-object-injection -- Fixture keys are the frozen definition's own step keys. */
// The record ids of a change request's progress, read from its attempts' placement
// (_plans/one-cr-store.md, 8.4): the snapshot's steps, gates and park (`ICrStateReader`), and the
// gate records a new run reads first (`readCrProgressFn`) — on the fakes, every attempt opened by
// `attempts.start` with the placement `IRecordPlacement` gave it, as the executor opens one. None
// picks a later failed, a superseded or another run's attempt: a restart, a re-plan, a redo's and a
// send-back's rounds, panel siblings, the park's failing seats and a design correction's kept gate.

import type { CrProgressGate, CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type { RoundPathLevel } from '../../../src/change-requests/core/domain/inputs/placement.js';
import type { Seat } from '../../../src/change-requests/core/domain/run-history.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CrStoreRecordPlacement } from '../../../src/change-requests/core/run-history/cr-store-runs.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import type { GateRecords } from '../../../src/change-requests/core/state/progress-records.js';
import { makeCrEvidenceFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-evidence.js';
import { makeCrProgressFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-progress.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeChangeRequestService } from '../../../src/shared/core/ports/__fakes__/FakeChangeRequestService.js';
import { FakeCrStateProjection } from '../../../src/shared/core/ports/__fakes__/FakeCrStateProjection.js';
import { FakeCrStore } from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import {
  editFakeCrView,
  ensureFakeCrDocument,
} from '../../../src/shared/core/ports/__fakes__/fake-cr-runs.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { TestCrEvidence } from '../../_helpers/store-facts.js';

const CR = '00000000-0000-4000-8000-0000000c8401';
const DEFINITION = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
// The default definition's steps the cases run: the architect, its design gate, the
// implementation (phases), a phase's developer and its code-review gate.
const ARCHITECT = 'cr/default-cr-2';
const DESIGN_GATE = 'cr/default-cr-3';
const IMPLEMENTATION = 'cr/default-cr-9';
const SINGLE: Seat = { kind: 'single', key: 'main' };

let serial = 0;

function world() {
  const store = createInMemoryStore();
  ensureFakeCrDocument(store, CR);
  store.crDefinitions.set(CR, { ...DEFINITION, hash: hashDefinitions(DEFINITION) });
  const crStore = new FakeCrStore(store);
  const placement = new CrStoreRecordPlacement(() => crStore);
  const reader = new FakeCrStateProjection(store, crStore);
  const progress = makeCrProgressFns({
    crStore,
    crProjection: reader,
    events: { publish: () => Promise.resolve() },
    crChanges: { bump: () => Promise.resolve(1) },
    changeRequests: new FakeChangeRequestService(store),
  });
  // An attempt opened where the workflow placed it, then settled to `status`.
  async function attempt(
    activityType: string,
    run: number,
    path: readonly RoundPathLevel[],
    status: string,
    seat: Seat = SINGLE,
    phaseId: string | null = null,
  ): Promise<string> {
    const placed = await placement.place({
      changeRequestId: CR,
      runNumber: run,
      path,
      seat,
      source: 'workflow',
    });
    serial += 1;
    const id = `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`;
    await crStore.attempts.start({
      id,
      changeRequestId: CR,
      phaseId,
      activityType,
      agentId: '00000000-0000-4000-8000-000000000010',
      attemptNumber: 1,
      inputData: {},
      correlationId: null,
      headAtStart: null,
      deploySha: null,
      taskQueue: null,
      startedAt: new Date(),
      placement: {
        runId: placed.runId,
        roundId: placed.roundId,
        seatKind: seat.kind,
        seatKey: seat.key,
        stepKey: path.map((level) => level.stepKey).join('/'),
        run,
        round: path.at(-1)?.round ?? 1,
      },
      retry: false,
      placeOnRetry: false,
    });
    await crStore.attempts.update(id, { status });
    // Created one after another: the derivation reads them in that order.
    const row = store.activityRecords.get(id);
    if (row !== undefined)
      store.activityRecords.set(id, {
        ...row,
        createdAt: new Date(Date.UTC(2026, 10, 1, 0, serial)),
      });
    return id;
  }
  function write(state: CrProgressState): void {
    store.crProjections.set(CR, {
      state,
      generation: state.generation,
      seq: state.seq,
      updatedAt: '2026-11-01T00:00:00.000Z',
    });
  }
  async function snapshot() {
    const read = await reader.read(CR);
    if (read === null) throw new Error('no snapshot');
    return read.state;
  }
  async function gates(): Promise<Record<string, GateRecords>> {
    return (await progress.readCrProgressFn({ changeRequestId: CR, correlationId: 'corr' })).gates;
  }
  const evidence = makeCrEvidenceFns({
    crStore,
    activityRecords: new FakeActivityRecordRepository(store),
    crEvidence: new TestCrEvidence(store),
  });
  return { store, placement, reader, attempt, write, snapshot, gates, evidence };
}

// A CR step's level of a round path.
function crLevel(
  stepId: string,
  round: number,
  gateCycle: number | null = null,
  openedBy?: RoundPathLevel['openedBy'],
): RoundPathLevel {
  const row = DEFINITION.cr.steps.find((step) => step.id === stepId);
  if (row === undefined) throw new Error(`no row ${stepId}`);
  return {
    stepKey: stepId,
    phaseNumber: null,
    stepIndex: row.stepIndex,
    kind: row.kind,
    round,
    gateCycle,
    phaseId: null,
    ...(openedBy !== undefined && { openedBy }),
  };
}

// A phase step's path: implementation → `phase-<n>` → the step, the phase's instance named.
function phasePath(
  phase: { id: string; number: number },
  phaseRound: number,
  stepId: string,
  round: number,
  gateCycle: number | null = null,
): RoundPathLevel[] {
  const row = DEFINITION.phase.steps.find((step) => step.id === stepId);
  if (row === undefined) throw new Error(`no row ${stepId}`);
  return [
    crLevel('default-cr-9', 1),
    {
      stepKey: `phase-${String(phase.number)}`,
      phaseNumber: phase.number,
      stepIndex: 0,
      kind: 'phase',
      round: phaseRound,
      gateCycle: null,
      phaseId: phase.id,
      ...(phaseRound > 1 && { openedBy: 'redo' as const }),
    },
    {
      stepKey: stepId,
      phaseNumber: phase.number,
      stepIndex: row.stepIndex,
      kind: row.kind,
      round,
      gateCycle,
      phaseId: phase.id,
      ...(round > 1 && gateCycle === null && { openedBy: 'redo' as const }),
    },
  ];
}

// The progress at a CR step: every frozen CR step defined, those named at their cycle.
function progressAt(
  cycles: Record<string, number>,
  rounds: Record<string, number>,
  run = 1,
): CrProgressState {
  const state = createCrState({
    crId: CR,
    definitionHash: hashDefinitions(DEFINITION),
  });
  state.seq = 1;
  for (const row of DEFINITION.cr.steps)
    state.steps[`cr/${row.id}`] = {
      stepIndex: row.stepIndex,
      kind: row.kind,
      statusOnEntry: row.config.statusOnEntry ?? 'design',
      activityType: row.kind === 'activity' ? row.activityType : null,
      status: (cycles[`cr/${row.id}`] ?? 0) > 0 ? 'running' : 'pending',
      cycle: cycles[`cr/${row.id}`] ?? 0,
    };
  state.run = run;
  state.rounds = rounds;
  return state;
}

function gate(cycle: number, over: Partial<CrProgressGate> = {}): CrProgressGate {
  return {
    cycle,
    at: 'validators',
    reviewRounds: cycle,
    checkFailures: 0,
    roundAllowance: 5,
    checkAllowance: 5,
    decisions: {},
    failedListRef: null,
    escalationPublished: false,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'open',
    overrideRef: null,
    ...over,
  };
}

describe('the record ids read from the attempts’ placement (one-cr-store 8.4)', () => {
  it('binds the accepted revise to its own round after the cursor advances and refuses stale reads', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 1, 1)], 'success');
    const id = await w.attempt('solution_architect', 1, [crLevel('default-cr-3', 2, 2)], 'success');
    await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 3, 3)], 'success');
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 3 },
      { 'default-cr-2': 1, 'default-cr-3': 3 },
    );
    const producer = state.steps[ARCHITECT];
    if (producer === undefined) throw new Error('missing architect');
    producer.status = 'success';
    producer.deliveryRecordRef = { kind: 'activity_record', id };
    state.gates[DESIGN_GATE] = gate(3);
    w.write(state);
    const binding = (await w.gates())[DESIGN_GATE]?.acceptedRevise;
    expect(binding).toEqual({ producerKey: ARCHITECT, recordId: id, round: 2 });
    const read = (generation = state.generation, round = 2) =>
      w.evidence.loadStepOutputsFn({
        changeRequestId: CR,
        correlationId: 'corr',
        steps: [
          {
            key: ARCHITECT,
            run: 1,
            generation,
            acceptedRecordId: id,
            places: [{ stepKey: 'default-cr-3', round }],
          },
        ],
      });
    await expect(read()).resolves.toMatchObject([{ activityRecordId: id }]);
    await expect(read(state.generation + 1)).rejects.toThrow('other_generation');
    await expect(read(state.generation, 3)).rejects.toThrow('other_round');
    producer.deliveryRecordRef = { kind: 'activity_record', id: 'replacement' };
    w.write(state);
    await expect(read()).rejects.toThrow('superseded');
    expect((await w.gates())[DESIGN_GATE]?.acceptedRevise).toBeUndefined();
    producer.deliveryRecordRef = { kind: 'activity_record', id };
    w.write(state);
    w.store.activityRecords.delete(id);
    await expect(read()).rejects.toThrow('missing');
  });

  it('a gate names every attempt of its entry across its send-backs; its producer, its accepted revises', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    const asked = await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'asked');
    const design = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-2', 1)],
      'success',
    );
    const review1 = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 1, 1)],
      'success',
    );
    // Cycle 2, a send-back: a failed revise, then the one accepted, then the review.
    const failedRevise = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'failed',
    );
    const revise = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
    );
    const review2 = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
    );
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 2 },
      { 'default-cr-2': 1, 'default-cr-3': 2 },
    );
    state.gates[DESIGN_GATE] = gate(2);
    w.write(state);
    const snapshot = await w.snapshot();
    const entry = [review1, failedRevise, revise, review2];
    expect(snapshot.gates[DESIGN_GATE]).toMatchObject({
      recordIds: entry,
      accumulatedRecordIds: entry,
      reviseRecordIds: [revise],
    });
    expect(snapshot.steps[DESIGN_GATE]?.recordIds).toEqual(entry);
    expect(snapshot.steps[ARCHITECT]?.recordIds).toEqual([asked, design, revise]);
    // The rebuild a new run reads first: the same, by placement.
    expect(await w.gates()).toEqual({
      [DESIGN_GATE]: { recordIds: entry, reviseRecordIds: [revise] },
    });
  });

  it('a redo opens a new entry: the step names only its redo round’s attempts, its reset gate none', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 1, 1)], 'success');
    // The redo of the architect: its round 2, opened by the redo; the gate after it reset (cycle 0).
    const redone = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-2', 2, null, 'redo')],
      'in_progress',
    );
    const state = progressAt({ [ARCHITECT]: 1 }, { 'default-cr-2': 2, 'default-cr-3': 1 });
    w.write(state);
    const snapshot = await w.snapshot();
    expect(snapshot.steps[ARCHITECT]?.recordIds).toEqual([redone]);
    expect(snapshot.steps[DESIGN_GATE]?.recordIds).toEqual([]);
    expect(await w.gates()).toEqual({});
  });

  it('a restart: the new run never names an earlier run’s attempt, newer or older', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    const oldReview = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 1, 1)],
      'failed',
    );
    await w.placement.openRun({
      changeRequestId: CR,
      cause: { kind: 'restart', redoRequestId: '00000000-0000-4000-8000-0000000c84ff' },
      startedBy: null,
    });
    const design = await w.attempt(
      'solution_architect',
      2,
      [crLevel('default-cr-2', 1)],
      'success',
    );
    const review = await w.attempt(
      'design_review_l1',
      2,
      [crLevel('default-cr-3', 1, 1)],
      'failed',
    );
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 1 },
      { 'default-cr-2': 1, 'default-cr-3': 1 },
      2,
    );
    state.gates[DESIGN_GATE] = gate(1);
    state.position = { ...state.position, crStepKey: DESIGN_GATE, crStepIndex: 3, cycle: 1 };
    state.park = {
      id: 'park',
      kind: 'no_verdict',
      cause: { kind: 'work', code: 'no_verdict' },
      reasonRef: null,
      stepKey: DESIGN_GATE,
      cycle: 1,
      since: '2026-11-01T00:00:00.000Z',
      allowedInputs: ['resume', 'redo'],
      sourceRef: null,
    };
    w.write(state);
    const snapshot = await w.snapshot();
    expect(snapshot.steps[ARCHITECT]?.recordIds).toEqual([design]);
    expect(snapshot.gates[DESIGN_GATE]?.recordIds).toEqual([review]);
    expect(snapshot.park?.recordIds).toEqual([review]);
    expect(snapshot.park?.recordIds).not.toContain(oldReview);
    expect(await w.gates()).toEqual({
      [DESIGN_GATE]: { recordIds: [review], reviseRecordIds: [] },
    });
  });

  it('a re-plan: the new phase instance names only its own attempts, its phase number the same', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    const superseded = { id: 'phase-old', number: 1 };
    const current = { id: 'phase-new', number: 1 };
    // Both generations of phase 1 in the document, the first superseded by the re-plan.
    const at = '2026-11-01T00:00:00.000Z';
    editFakeCrView(w.store, CR, (view) => ({
      ...view,
      phases: [superseded, current].map((phase, index) => ({
        id: phase.id,
        phaseNumber: 1,
        phaseName: 'Phase 1',
        description: null,
        status: index === 0 ? 'cancelled' : 'in_progress',
        commitSha: null,
        commitMessage: null,
        startedAt: at,
        completedAt: null,
        generation: index + 1,
        supersededAt: index === 0 ? at : null,
        runId: null,
        createdAt: at,
        updatedAt: at,
        changes: null,
      })),
    }));
    await w.attempt(
      'developer',
      1,
      phasePath(superseded, 1, 'default-phase-1', 1),
      'success',
      SINGLE,
      null,
    );
    await w.attempt(
      'code_review_l1',
      1,
      phasePath(superseded, 1, 'default-phase-2', 1, 1),
      'success',
    );
    // Re-planned: phase 1 again, a new instance, its rounds the next.
    const developed = await w.attempt(
      'developer',
      1,
      phasePath(current, 2, 'default-phase-1', 2),
      'success',
    );
    const reviewed = await w.attempt(
      'code_review_l1',
      1,
      phasePath(current, 2, 'default-phase-2', 2, 1),
      'failed',
    );
    const state = progressAt(
      { [IMPLEMENTATION]: 1 },
      {
        'default-cr-9': 1,
        'default-cr-9/phase-1': 2,
        'default-cr-9/phase-1/default-phase-1': 2,
        'default-cr-9/phase-1/default-phase-2': 2,
      },
    );
    state.phases = [
      { id: current.id, number: 1, name: 'Phase 1', description: null, status: 'in_progress' },
    ];
    for (const row of DEFINITION.phase.steps)
      state.steps[`phase:${current.id}/${row.id}`] = {
        stepIndex: row.stepIndex,
        kind: row.kind,
        statusOnEntry: 'implementation',
        activityType: row.kind === 'activity' ? row.activityType : null,
        status: row.id === 'default-phase-1' ? 'success' : 'pending',
        cycle: ['default-phase-1', 'default-phase-2'].includes(row.id) ? 1 : 0,
      };
    state.gates[`phase:${current.id}/default-phase-2`] = gate(1);
    w.write(state);
    const snapshot = await w.snapshot();
    expect(snapshot.steps[`phase:${current.id}/default-phase-1`]?.recordIds).toEqual([developed]);
    expect(snapshot.gates[`phase:${current.id}/default-phase-2`]?.recordIds).toEqual([reviewed]);
  });

  it('panel siblings: a gate names every seat, its accepted revise is the consolidator’s, never a member’s or a failed one', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    const review1 = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 1, 1)],
      'success',
    );
    const member1 = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
      { kind: 'panel_member', key: 'm1' },
    );
    const member2 = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
      { kind: 'panel_member', key: 'm2' },
    );
    const consolidated = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
      { kind: 'panel_consolidator', key: 'consolidator' },
    );
    // A member that failed later in the round is no revise either.
    const lateMember = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'failed',
      { kind: 'panel_member', key: 'm3' },
    );
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 2 },
      { 'default-cr-2': 1, 'default-cr-3': 2 },
    );
    state.gates[DESIGN_GATE] = gate(2);
    w.write(state);
    const snapshot = await w.snapshot();
    expect(snapshot.gates[DESIGN_GATE]?.recordIds).toEqual([
      review1,
      member1,
      member2,
      consolidated,
      lateMember,
    ]);
    expect(snapshot.gates[DESIGN_GATE]?.reviseRecordIds).toEqual([consolidated]);
    expect((await w.gates())[DESIGN_GATE]?.reviseRecordIds).toEqual([consolidated]);
  });

  it('the park names its round’s failing validators — each seat’s latest — never an earlier round’s or a retried one', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    const earlierRound = await w.attempt(
      'design_review_l3',
      1,
      [crLevel('default-cr-3', 1, 1)],
      'failed',
    );
    await w.attempt('solution_architect', 1, [crLevel('default-cr-3', 2, 2)], 'success');
    // Cycle 2: l1 failed, then ran again and delivered; l2 and l3 failed; a member of l1's panel.
    const retried = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'failed',
    );
    await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 2, 2)], 'success');
    const l2 = await w.attempt('design_review_l2', 1, [crLevel('default-cr-3', 2, 2)], 'failed');
    const l3 = await w.attempt('design_review_l3', 1, [crLevel('default-cr-3', 2, 2)], 'blocked');
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 2 },
      { 'default-cr-2': 1, 'default-cr-3': 2 },
    );
    state.gates[DESIGN_GATE] = gate(2);
    state.position = { ...state.position, crStepKey: DESIGN_GATE, crStepIndex: 3, cycle: 2 };
    state.park = {
      id: 'park',
      kind: 'no_verdict',
      cause: { kind: 'work', code: 'no_verdict' },
      reasonRef: null,
      stepKey: DESIGN_GATE,
      cycle: 2,
      since: '2026-11-01T00:00:00.000Z',
      allowedInputs: ['resume', 'redo'],
      sourceRef: null,
    };
    w.write(state);
    const snapshot = await w.snapshot();
    expect(snapshot.park?.recordIds).toEqual([l2, l3]);
    expect(snapshot.park?.recordIds).not.toContain(retried);
    expect(snapshot.park?.recordIds).not.toContain(earlierRound);
    // A wait on a person parks on no attempt.
    state.park = { ...state.park, kind: 'verdict_wait', allowedInputs: ['verdict', 'redo'] };
    w.write(state);
    expect((await w.snapshot()).park?.recordIds).toEqual([]);
  });

  it('an exhausted gate whose last round failed on none names every attempt of its entry but a member’s', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    const crashed = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 1, 1)],
      'failed',
    );
    const review1 = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 1, 1)],
      'success',
    );
    await w.attempt('solution_architect', 1, [crLevel('default-cr-3', 2, 2)], 'success', {
      kind: 'panel_member',
      key: 'm1',
    });
    const revise = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
      { kind: 'panel_consolidator', key: 'consolidator' },
    );
    const review2 = await w.attempt(
      'design_review_l1',
      1,
      [crLevel('default-cr-3', 2, 2)],
      'success',
    );
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 2 },
      { 'default-cr-2': 1, 'default-cr-3': 2 },
    );
    state.gates[DESIGN_GATE] = gate(2, {
      at: 'exhausted',
      outcome: 'exhausted',
      exhaustedBudget: 'review',
      exhaustedResumeAt: 'revise',
    });
    state.position = {
      ...state.position,
      crStepKey: DESIGN_GATE,
      crStepIndex: 3,
      cycle: 2,
      gateAt: 'exhausted',
    };
    state.park = {
      id: 'park',
      kind: 'exhausted',
      cause: { kind: 'work', code: 'exhausted' },
      reasonRef: null,
      stepKey: DESIGN_GATE,
      cycle: 2,
      since: '2026-11-01T00:00:00.000Z',
      allowedInputs: ['grant_rounds', 'override', 'redo'],
      sourceRef: null,
      exhaustedBudget: 'review',
    };
    w.write(state);
    expect((await w.snapshot()).park?.recordIds).toEqual([crashed, review1, revise, review2]);
    state.park = { ...state.park, kind: 'error', beforeDispatch: true, allowedInputs: ['resume'] };
    w.write(state);
    expect((await w.snapshot()).park?.recordIds).toEqual([]);
  });

  it('a design correction’s kept gate names its records from its entry cycle on, though its round is a send-back', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 1, 1)], 'success');
    await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 2, 2)], 'success');
    const kept = await w.attempt('design_review_l1', 1, [crLevel('default-cr-3', 3, 3)], 'success');
    const state = progressAt(
      { [ARCHITECT]: 1, [DESIGN_GATE]: 3 },
      { 'default-cr-2': 1, 'default-cr-3': 3 },
    );
    state.gates[DESIGN_GATE] = gate(3, { entryCycle: 3 });
    w.write(state);
    const snapshot = await w.snapshot();
    expect(snapshot.gates[DESIGN_GATE]?.recordIds).toEqual([kept]);
    expect(snapshot.steps[DESIGN_GATE]?.recordIds).toEqual([kept]);
    expect(await w.gates()).toEqual({ [DESIGN_GATE]: { recordIds: [kept], reviseRecordIds: [] } });
  });

  it('the park’s `cr.state.changed` names the attempts it parked on, as the event always did', async () => {
    const w = world();
    await w.placement.openRun({ changeRequestId: CR, cause: { kind: 'start' }, startedBy: null });
    await w.attempt('solution_architect', 1, [crLevel('default-cr-2', 1)], 'success');
    const failing = await w.attempt(
      'solution_architect',
      1,
      [crLevel('default-cr-2', 2, null, 'redo')],
      'failed',
    );
    const state = progressAt({ [ARCHITECT]: 1 }, { 'default-cr-2': 2 });
    state.position = { ...state.position, crStepKey: ARCHITECT, crStepIndex: 2, cycle: 1 };
    w.write(state);
    const parked = structuredClone(state);
    parked.seq += 1;
    parked.park = {
      id: 'park',
      kind: 'error',
      cause: { kind: 'work', code: 'error' },
      reasonRef: null,
      stepKey: ARCHITECT,
      cycle: 1,
      since: '2026-11-01T00:00:00.000Z',
      allowedInputs: ['resume', 'redo'],
      sourceRef: null,
    };
    await w.reader.project(parked, 'corr');
    const event = w.store.eventLog.findLast((row) => row.eventType === 'cr.state.changed');
    expect(event?.eventData['park']).toMatchObject({ id: 'park', recordIds: [failing] });
    // The stored progress names none.
    expect(w.store.crProjections.get(CR)?.state.park).not.toHaveProperty('recordIds');
  });

  it('a progress from before run history names none', async () => {
    const w = world();
    const state = progressAt({ [ARCHITECT]: 1 }, {});
    Reflect.deleteProperty(state, 'rounds');
    Reflect.deleteProperty(state, 'run');
    w.write(state);
    const snapshot = await w.snapshot();
    expect(Object.values(snapshot.steps).every((step) => step.recordIds.length === 0)).toBe(true);
  });
});
