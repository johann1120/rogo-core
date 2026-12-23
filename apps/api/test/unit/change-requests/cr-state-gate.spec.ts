import type { CrStateInput } from '@rogo/api-schemas';
import { describe, expect, it, vi } from 'vitest';
import type { CrWorkflowInput } from '../../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';
import { acceptInput, clearFor } from '../../../src/change-requests/core/state/index.js';
import { startStep, stepEntry } from '../../../src/change-requests/core/state/status.js';
import type {
  GateCursor,
  RawExecuteResult,
} from '../../../src/change-requests/infrastructure/temporal/workflows/gate-cursor.js';
import { parkAttribution } from '../../../src/change-requests/infrastructure/temporal/workflows/shared-steps.js';
import {
  activityState,
  gateState,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-gate.js';
import {
  defineStep,
  type EvidenceActivities,
  StateRuntime,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import { runGateWithAccounting as runGateCycle } from '../../_helpers/gate-accounting.js';
import { continuedRuntime, memoryProgress } from '../../_helpers/memory-progress.js';

function fixture(maxCycles = 3, versioned = false) {
  const gate: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
    id: 'gate',
    stepIndex: 2,
    nextStepIndex: null,
    kind: 'gate_cycle',
    activityType: null,
    config: {
      producerActivityType: 'producer',
      validatorActivityTypes: versioned ? ['local_verification', 'reviewer'] : ['reviewer'],
      ...(versioned && { levelId: 'developer', maxCheckFailures: 1 }),
      maxCycles,
      approvalPolicy: 'all',
      onBlock: 'notify_human',
      statusOnEntry: 'design_review',
    },
  };
  const definition = {
    id: 'def',
    name: 'test',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [gate],
  };
  const input: CrWorkflowInput = {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, id: 'phase', kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'cr',
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'test',
      projectName: 'test',
      productId: 'test',
      productName: 'test',
      customerId: 'test',
      customerName: 'test',
      clientId: 'test',
      clientName: 'test',
    },
  };
  const evidence = new Map<string, Record<string, unknown>>();
  const activities: EvidenceActivities = {
    ...memoryProgress(),
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, structuredClone(payload));
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(structuredClone(evidence.get(id) ?? {})),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
  const runtime = new StateRuntime(input, activities);
  runtime.change((state) => {
    state.position = {
      crStepKey: 'cr/gate',
      crStepIndex: 2,
      phaseId: null,
      phaseIndex: -1,
      phaseStepKey: null,
      phaseStepIndex: -1,
      activityType: null,
      cycle: 1,
      gateAt: null,
    };
    const step = state.steps['cr/gate'];
    if (step !== undefined) {
      step.status = 'running';
      step.cycle = 1;
    }
  });
  const human = {
    awaitVerdict: () => Promise.reject(new Error('unexpected person')),
    clearVerdicts: () => {
      /* Fixture runs no human seats. */
    },
  };
  const run = (runtime: StateRuntime, exec: Parameters<typeof runGateCycle>[2]) =>
    runGateCycle(
      { ...activityState(runtime, gate), findingProtocol: () => true },
      gate,
      exec,
      () => Promise.resolve(),
      human,
      () => true,
    );
  const release = (
    kind: 'resume' | 'grant_rounds',
    rounds = 1,
    budget: 'review' | 'checks' = 'review',
  ) => {
    runtime.change((state) => {
      state.park = {
        id: 'park',
        kind: kind === 'resume' ? 'error' : 'exhausted',
        cause: { kind: 'system', code: 'test' },
        reasonRef: null,
        stepKey: 'cr/gate',
        cycle: state.position.cycle,
        since: '2026-10-23T12:00:00.000Z',
        sourceRef: null,
        allowedInputs: kind === 'resume' ? ['resume'] : ['grant_rounds'],
        ...(kind === 'grant_rounds' && { exhaustedBudget: budget }),
      };
    });
    const base = {
      id: 'input',
      source: { kind: 'control' as const, id: 'control' },
      generation: 0,
      parkId: 'park',
      position: { stepKey: 'cr/gate', cycle: runtime.state.position.cycle, seq: runtime.state.seq },
    };
    const input: CrStateInput =
      kind === 'resume' ? { ...base, kind } : { ...base, kind, budget, rounds };
    if (
      runtime.state.steps['cr/gate']?.status === 'blocked' ||
      runtime.state.steps['cr/gate']?.status === 'failed'
    ) {
      expect(stepEntry(runtime.state, 'cr/gate').restore).toBe(true);
      expect(() => {
        runtime.change((state) => {
          startStep(state, 'cr/gate');
        });
      }).toThrow();
    }
    runtime.state = clearFor(acceptInput(runtime.state, input).state, {
      kind,
      inputId: input.id,
    }).state;
    return continuedRuntime(runtime.input, activities, structuredClone(runtime.state));
  };
  return { runtime, run, release, gate };
}
function scripted(decision: string, failProducer = false) {
  return vi.fn<Parameters<typeof runGateCycle>[2]>().mockImplementation((call) => {
    if (call.activityType === 'producer' && failProducer)
      return Promise.reject(new Error('install failed'));
    const output =
      call.activityType === 'reviewer'
        ? { decision, comments: 'exact original failure' }
        : { assuranceLevel: 3 };
    return Promise.resolve({
      activityRecordId: `${call.activityType}-${String(call.cycle ?? 1)}`,
      result: {
        status: 'success',
        outputData: { shape: 'system_result', summary: 'fixture', ...output },
        artifacts: [],
      },
    });
  });
}

describe('compact gate rehydration', () => {
  it('finishes a legacy cursor with prior fixes without upgrading its declared level', async () => {
    const f = fixture(2);
    const exec = scripted('rejected');
    expect((await f.run(f.runtime, exec)).status).toBe('blocked');
    const owner = gateState(f.runtime, f.gate, 'cr/gate');
    const cursor = await owner.read();
    if (!cursor?.memory.revisedAgainst) throw new Error('missing prior revise');
    cursor.memory.revisedAgainst.fixes = [
      { part: 'a', entries: ['reviewer:producer:old'], reason: 'legacy fix' },
    ];
    await owner.write(cursor, 'exhausted');
    f.gate.config.levelId = 'developer';
    const restored = await f.release('grant_rounds');
    expect(
      (await gateState(restored, f.gate, 'cr/gate').read())?.memory.revisedAgainst?.fixes,
    ).toEqual(cursor.memory.revisedAgainst.fixes);
    expect((await f.run(restored, scripted('approved'))).status).toBe('success');
    expect(restored.state.gates['cr/gate']?.findingProtocol).toBeUndefined();
  });

  it('pins finding protocol at entry, keeps siblings through check failure and closes only the answered one', async () => {
    const f = fixture(5, true);
    const entries = ['A', 'B'].map((findingId) => ({
      source: 'reviewer' as const,
      reviewer: 'reviewer',
      producer: 'producer',
      obligationId: 'same',
      deliveryRecordId: 'opening',
      ledgerDigest: 'ledger',
      findingId,
      reason: 'defect',
      anchor: 'a:1',
      toHold: findingId,
      origin: findingOrigin('review-1', findingId),
    }));
    const hands: string[][] = [];
    let checks = 0;
    let reviews = 0;
    const execute: Parameters<typeof runGateCycle>[2] = (call) => {
      const reviewer = call.activityType === 'reviewer';
      const check = call.activityType === 'local_verification';
      if (check) checks++;
      if (reviewer) reviews++;
      if (!check && !reviewer)
        hands.push(
          (call.failedList ?? []).flatMap((entry) =>
            entry.source === 'reviewer' ? [entry.findingId ?? ''] : [],
          ),
        );
      const rejected = check ? checks === 2 : reviewer && reviews < 3;
      const closedRows = entries
        .filter((entry) => reviews === (entry.findingId === 'A' ? 2 : 3))
        .map((entry) => ({ id: entry.origin.id, status: 'closed', evidence: ['a:2'] }));
      return Promise.resolve({
        activityRecordId: reviewer
          ? `review-${String(reviews)}`
          : call.activityType + String(call.cycle),
        result: {
          status: 'success',
          artifacts: [],
          outputData: {
            shape: 'system_result',
            summary: 'case',
            decision: rejected ? 'rejected' : 'approved',
            ...(reviewer && {
              failedList: reviews === 1 ? entries : [],
              structuredVerdict: { closedRows },
            }),
          },
        },
      });
    };
    expect((await f.run(f.runtime, execute)).status).toBe('blocked');
    const restored = await f.release('grant_rounds', 1, 'checks');
    const owner = gateState(restored, f.gate, 'cr/gate');
    const cursor = await owner.read();
    if (!cursor) throw new Error('missing cursor');
    expect(cursor.memory.findingProtocol).toBe(2);
    const mixed = structuredClone(cursor);
    delete mixed.memory.findingProtocol;
    await expect(owner.write(mixed)).rejects.toThrow('mixed finding protocol');
    expect((await f.run(restored, execute)).status).toBe('success');
    expect(hands).toEqual([['A', 'B'], ['A', 'B'], ['B']]);
    expect(restored.state.gates['cr/gate']).toMatchObject({
      findingProtocol: 2,
      reviewRounds: 3,
      checkFailures: 1,
    });
  });
  it("reads a step's saved result on a restarted run, by its step", async () => {
    const f = fixture();
    const ids = Array.from({ length: 20 }, (_, index) => `planner-${String(index)}`);
    const output = { phases: [{ name: 'stored planner output' }], assuranceLevel: 2 };
    const resultRef = await f.runtime.save('record_bundle', {
      result: { status: 'success', activityRecordIds: ids, outputData: output },
    });
    f.runtime.change((state) => {
      const step = state.steps['cr/gate'];
      if (step === undefined) throw new Error('missing fixture');
      step.resultRef = resultRef;
    });
    const seeded = await continuedRuntime(f.runtime.input, f.runtime.activities, f.runtime.state);
    await seeded.hydrate();
    // The run holds the projection, by step (one-cr-store 8.4) — of the phases, their count alone;
    // the planner's whole output is loaded by synthesizePhasesFn.
    expect(seeded.outputs.get('cr/gate')).toEqual({ assuranceLevel: 2, plannerPhaseCount: 1 });
  });

  it.each([
    ['system:dispatcher', 'heartbeat', 1],
    ['system:dispatcher', 'worker_shutdown', 1],
    ['operator', 'heartbeat', 0],
    ['system:dispatcher', 'error', 0],
  ])('counts an applied %s resume of %s with its scoped automatic allowance', async (by, code, automatic) => {
    const f = fixture();
    vi.spyOn(f.runtime.activities, 'loadCrInputFn').mockResolvedValue({
      data: { by },
      disposition: 'pending',
      receipt: null,
    });
    f.runtime.change((state) => {
      state.park = {
        id: 'interrupt',
        kind: 'error',
        cause: { kind: 'system', code },
        stepKey: 'cr/gate',
        cycle: 1,
        since: '2026-10-23T12:00:00.000Z',
        reasonRef: null,
        sourceRef: null,
        allowedInputs: ['resume'],
      };
    });
    const input: CrStateInput = {
      kind: 'resume',
      id: 'resume',
      source: { kind: 'control', id: 'delivery' },
      generation: 0,
      parkId: 'interrupt',
      position: { stepKey: 'cr/gate', cycle: 1, seq: f.runtime.state.seq },
    };
    f.runtime.state = acceptInput(f.runtime.state, input).state;
    await f.runtime.releasePark(input);
    await f.runtime.consumeApplied(input);
    expect(f.runtime.state.counters['cr/gate']).toEqual({
      continuations: 0,
      interruptResumes: automatic,
      retries: 1,
    });
    const seeded = await continuedRuntime(f.runtime.input, f.runtime.activities, f.runtime.state);
    expect(seeded.state.counters).toEqual(f.runtime.state.counters);
    await expect(seeded.releasePark(input)).rejects.toThrow('clearing input was not accepted');
    expect(seeded.state.counters['cr/gate']?.interruptResumes).toBe(automatic);
  });

  it('merges parallel completed decisions into the exact saved evidence, only within one validator round', async () => {
    const f = fixture();
    const row = f.runtime.input.definition.steps[0];
    if (row?.kind !== 'gate_cycle') throw new Error('missing fixture gate');
    const store = gateState(f.runtime, row, 'cr/gate');
    const cursor: GateCursor = {
      phaseId: null,
      stepIndex: row.stepIndex,
      stepId: row.id,
      at: 'validators',
      cycle: 1,
      decided: new Map(),
      memory: {
        accumulated: [],
        recordIds: [],
        failedList: [],
        reviseOutputs: [],
        escalationPublished: false,
        mustFixOutstanding: false,
        noVerdictOutstanding: null,
        producerPanel: { last: { memberRecordIds: [], panelKeys: [] } },
      },
    };
    await store.write(cursor);
    const approval: RawExecuteResult = {
      status: 'success',
      activityRecordId: 'a',
      outputData: { decision: 'approved', comments: 'exact sibling payload' },
      errorMessage: null,
    };
    await Promise.all([
      store.write({ ...cursor, decided: new Map([['reviewer_a', approval]]) }),
      store.write({ ...cursor, decided: new Map() }),
    ]);
    expect((await store.read())?.decided.get('reviewer_a')).toEqual(approval);
    await store.write({ ...cursor, at: 'revise' });
    await store.write({ ...cursor, cycle: 2 });
    expect((await store.read())?.decided.size).toBe(0);
  });

  it.each([
    'blocked',
    'failed',
  ] as const)('restores %s through running before a fresh dispatch', async (status) => {
    const f = fixture(5);
    const result = await f.run(f.runtime, scripted('rejected'));
    expect(result.status).toBe('blocked');
    const key = 'cr/gate';
    f.runtime.change((state) => {
      const step = state.steps['cr/gate'];
      if (step === undefined) throw new Error('missing gate');
      step.status = status;
    });
    const restored = await f.release('grant_rounds', 2);
    expect(stepEntry(restored.state, key)).toEqual({
      afterPark: true,
      wait: false,
      restore: false,
    });
    restored.change((state) => {
      startStep(state, key);
    });
    expect(restored.state.steps['cr/gate']?.status).toBe('running');
    expect(restored.state.gates['cr/gate']).toMatchObject({
      roundAllowance: 7,
      reviewRounds: 5,
      at: 'revise',
    });
    const dispatch = scripted('approved');
    await f.run(restored, dispatch);
    expect(dispatch.mock.calls.map(([call]) => call.activityType)).toEqual([
      'producer',
      'reviewer',
    ]);
    expect(restored.state.gates['cr/gate']).toMatchObject({ roundAllowance: 7, reviewRounds: 6 });
  });

  it('resumes a failed revise in cycle two without repeating the first review', async () => {
    const f = fixture();
    const failure = await f.run(f.runtime, scripted('rejected', true));
    expect(failure.status).toBe('failed');
    expect(parkAttribution(failure)).toEqual({ activityType: 'producer', recordIds: [] });
    expect(f.runtime.state.position.cycle).toBe(2);
    const resumed = await f.release('resume');
    const exec = scripted('approved');
    expect((await f.run(resumed, exec)).status).toBe('success');
    expect(exec.mock.calls.map(([call]) => [call.activityType, call.cycle])).toEqual([
      ['producer', 2],
      ['reviewer', 2],
    ]);
    expect(exec.mock.calls[0]?.[0].priorComments).toEqual([
      '[cycle 1][reviewer] exact original failure',
    ]);
    expect(resumed.state.steps['cr/gate']?.assuranceLevel).toBe(3);
  });
  it('uses an explicit grant to revise before the added review round', async () => {
    const f = fixture(1);
    expect((await f.run(f.runtime, scripted('rejected'))).status).toBe('blocked');
    expect(f.runtime.state.gates['cr/gate']?.outcome).toBe('exhausted');
    const resumed = await f.release('grant_rounds');
    const exec = scripted('approved');
    expect((await f.run(resumed, exec)).status).toBe('success');
    expect(exec.mock.calls.map(([call]) => [call.activityType, call.cycle])).toEqual([
      ['producer', 2],
      ['reviewer', 2],
    ]);
    expect(resumed.state.gates['cr/gate']?.roundAllowance).toBe(2);
  });
  it('keeps review charges and explicit grants independent across two canonical phase IDs', async () => {
    const base = fixture(1);
    const row = base.runtime.input.definition.steps[0];
    if (row?.kind !== 'gate_cycle') throw new Error('no gate row');
    const runtime = new StateRuntime(
      {
        ...base.runtime.input,
        definition: {
          ...base.runtime.input.definition,
          steps: [
            {
              id: 'phases',
              stepIndex: 0,
              nextStepIndex: null,
              kind: 'child_workflow',
              activityType: null,
              config: { workflowKind: 'phase' },
            },
          ],
        },
        phaseDefinition: { ...base.runtime.input.phaseDefinition, steps: [row] },
      },
      base.runtime.activities,
    );
    runtime.change((state) => {
      state.phases = [
        { id: 'one', number: 1, name: 'One', description: null, status: 'pending' },
        { id: 'two', number: 2, name: 'Two', description: null, status: 'pending' },
      ];
      defineStep(state, row, 'one');
      defineStep(state, row, 'two');
    });
    const enter = (id: 'one' | 'two') => {
      runtime.change((state) => {
        const child = state.steps['cr/phases'];
        const step = new Map(Object.entries(state.steps)).get(`phase:${id}/gate`);
        if (child === undefined || step === undefined) throw new Error('no phase owner');
        child.status = 'running';
        child.cycle = 1;
        step.status = 'running';
        step.cycle = 1;
        state.position = {
          crStepKey: 'cr/phases',
          crStepIndex: 0,
          phaseId: id,
          phaseIndex: id === 'one' ? 0 : 1,
          phaseStepKey: `phase:${id}/gate`,
          phaseStepIndex: row.stepIndex,
          activityType: 'reviewer',
          cycle: 1,
          gateAt: new Map(Object.entries(state.gates)).get(`phase:${id}/gate`)?.at ?? null,
        };
      });
    };
    enter('one');
    const first = gateState(runtime, row, 'phase:one/gate');
    await first.configureBudget(1, 2);
    enter('two');
    const second = gateState(runtime, row, 'phase:two/gate');
    await second.configureBudget(1, 2);
    const untouched = structuredClone(runtime.state.gates['phase:two/gate']);
    enter('one');
    await first.reserveReview(1);
    first.reviewScheduled(1);
    await first.exhaust('review', 'validators');
    runtime.change((state) => {
      state.park = {
        id: 'first-phase-cap',
        kind: 'exhausted',
        cause: { kind: 'work', code: 'exhausted' },
        reasonRef: null,
        sourceRef: null,
        stepKey: 'phase:one/gate',
        cycle: 1,
        since: '2026-10-23T12:00:00Z',
        allowedInputs: ['grant_rounds'],
        exhaustedBudget: 'review',
      };
    });
    const grant: CrStateInput = {
      id: 'first-only',
      kind: 'grant_rounds',
      budget: 'review',
      rounds: 3,
      source: { kind: 'control', id: 'first-phase-grant' },
      generation: 0,
      parkId: 'first-phase-cap',
      position: { stepKey: 'phase:one/gate', cycle: 1, seq: runtime.state.seq },
    };
    runtime.state = clearFor(acceptInput(runtime.state, grant).state, {
      kind: 'grant_rounds',
      inputId: grant.id,
    }).state;
    expect(runtime.state.gates['phase:one/gate']).toMatchObject({
      reviewRounds: 1,
      roundAllowance: 4,
      baseRoundAllowance: 1,
    });
    expect(runtime.state.gates['phase:two/gate']).toEqual(untouched);
    enter('two');
    await second.reserveReview(1);
    second.reviewScheduled(1);
    expect(runtime.state.gates['phase:two/gate']).toMatchObject({
      reviewRounds: 1,
      roundAllowance: 1,
      baseRoundAllowance: 1,
    });
    expect(runtime.state.gates['phase:one/gate']).toMatchObject({
      reviewRounds: 1,
      roundAllowance: 4,
      baseRoundAllowance: 1,
    });
  });
});

// Plan 2.4: the step's routing facts — hoisted by the gate over every revise output
// (`hoistOutput`) and by `retainResult` over the delivered result — read through
// `projectStepOutput`: a level record's `forWorkflow` part first, a flat record's top level after.
// A record that states them in the part leaves the step exactly as one that states them flat.

// The gate reviews first: the producer revises in cycles 2, 3, … delivering `revises[cycle - 2]`,
// and the reviewer rejects until the producer has delivered every revise.
function rounds(revises: Record<string, unknown>[]) {
  return vi.fn<Parameters<typeof runGateCycle>[2]>().mockImplementation((call) => {
    const cycle = call.cycle ?? 1;
    const output =
      call.activityType === 'reviewer'
        ? { decision: cycle <= revises.length ? 'rejected' : 'approved', comments: 'again' }
        : (revises[cycle - 2] ?? {});
    return Promise.resolve({
      activityRecordId: `${call.activityType}-${String(cycle)}`,
      result: {
        status: 'success',
        outputData: { shape: 'system_result', summary: 'fixture', ...output },
        artifacts: [],
      },
    });
  });
}

function facts(runtime: StateRuntime) {
  const step = runtime.state.steps['cr/gate'];
  return {
    assuranceLevel: step?.assuranceLevel,
    assurancePinned: step?.assurancePinned,
    oneWayDoor: step?.oneWayDoor,
    plannerPhaseCount: step?.plannerPhaseCount,
  };
}

describe('routing facts through the projection', () => {
  // The gate keeps its earlier revise outputs projected and its latest whole
  // (`projectReviseOutputs`): the level comes from an earlier one, the door from the latest.
  it("hoists every revise's forWorkflow level and door onto the gate's step, as flat ones", async () => {
    const nested = fixture();
    expect(
      (
        await nested.run(
          nested.runtime,
          rounds([{ forWorkflow: { assuranceLevel: 3 } }, { forWorkflow: { oneWayDoor: true } }]),
        )
      ).status,
    ).toBe('success');
    const flat = fixture();
    expect(
      (await flat.run(flat.runtime, rounds([{ assuranceLevel: 3 }, { oneWayDoor: true }]))).status,
    ).toBe('success');
    expect(facts(nested.runtime)).toMatchObject({ assuranceLevel: 3, oneWayDoor: true });
    expect(facts(nested.runtime)).toEqual(facts(flat.runtime));
  });

  it('retains a delivered result’s forWorkflow facts and phase count as it retains flat ones', async () => {
    const nested = fixture();
    await nested.runtime.retainResult('cr/gate', {
      status: 'success',
      activityRecordIds: ['planner-1'],
      outputData: {
        phases: [{ name: 'one' }, { name: 'two' }, { name: 'three' }],
        forWorkflow: {
          assuranceLevel: 3,
          assuranceLevelPinned: true,
          oneWayDoor: true,
          plannerPhaseCount: 3,
        },
      },
    });
    const flat = fixture();
    await flat.runtime.retainResult('cr/gate', {
      status: 'success',
      activityRecordIds: ['planner-1'],
      outputData: {
        assuranceLevel: 3,
        assuranceLevelPinned: true,
        oneWayDoor: true,
        phases: [{ name: 'one' }, { name: 'two' }, { name: 'three' }],
      },
    });
    expect(facts(nested.runtime)).toEqual({
      assuranceLevel: 3,
      assurancePinned: true,
      oneWayDoor: true,
      plannerPhaseCount: 3,
    });
    expect(facts(flat.runtime)).toEqual(facts(nested.runtime));
    // What the workflow keeps of the output is the projection, never the phases.
    expect(nested.runtime.outputs.get('cr/gate')).toEqual({
      assuranceLevel: 3,
      assuranceLevelPinned: true,
      oneWayDoor: true,
      plannerPhaseCount: 3,
    });
  });

  it("takes the count forWorkflow states over a phases array's length, and none from a non-array", async () => {
    const stated = fixture();
    await stated.runtime.retainResult('cr/gate', {
      status: 'success',
      activityRecordIds: ['planner-1'],
      outputData: { phases: [{ name: 'one' }], forWorkflow: { plannerPhaseCount: 2 } },
    });
    expect(facts(stated.runtime).plannerPhaseCount).toBe(2);
    const none = fixture();
    await none.runtime.retainResult('cr/gate', {
      status: 'success',
      activityRecordIds: ['planner-1'],
      outputData: { phases: 'one' },
    });
    expect(facts(none.runtime).plannerPhaseCount).toBeUndefined();
  });

  it('leaves prUrl a top-level fact of the result', async () => {
    const f = fixture();
    await f.runtime.retainResult('cr/gate', {
      status: 'success',
      activityRecordIds: ['closer-1'],
      outputData: { prUrl: 'https://example.test/pr/7', forWorkflow: {} },
    });
    expect(f.runtime.state.delivery.pr).toEqual({ url: 'https://example.test/pr/7', number: null });
    expect(f.runtime.outputs.get('cr/gate')).toEqual({});
  });
});

// One-cr-store 8.4: a gate's attempts are no progress. A run holds them in memory from its first
// read (`readCrProgressFn`, by placement) on; the gate's saved memory names none.
function gateRow(f: ReturnType<typeof fixture>) {
  const row = f.runtime.input.definition.steps[0];
  if (row?.kind !== 'gate_cycle') throw new Error('missing fixture gate');
  return row;
}
function cursorOf(recordIds: string[]): GateCursor {
  return {
    phaseId: null,
    stepIndex: 2,
    stepId: 'gate',
    at: 'validators',
    cycle: 1,
    decided: new Map(),
    memory: {
      accumulated: [],
      recordIds,
      failedList: [],
      reviseOutputs: [],
      escalationPublished: false,
      mustFixOutstanding: false,
      noVerdictOutstanding: null,
      producerPanel: { last: { memberRecordIds: [], panelKeys: [] } },
    },
  };
}

describe('the gate records a run holds', () => {
  it('keeps them within the run, saves its memory without them, and a new run reads them first', async () => {
    const f = fixture();
    const owner = gateState(f.runtime, gateRow(f), 'cr/gate');
    await owner.configureBudget(3);
    f.runtime.noteGateRecord('cr/gate', 'reviewer-1');
    await owner.write(cursorOf(['reviewer-1', 'reviewer-2']));
    expect(f.runtime.gateRecordsOf('cr/gate')).toEqual({
      recordIds: ['reviewer-1', 'reviewer-2'],
      reviseRecordIds: [],
    });
    const gate = f.runtime.state.gates['cr/gate'];
    expect(gate).not.toHaveProperty('recordIds');
    expect(gate).not.toHaveProperty('reviseRecordIds');
    const saved = await f.runtime.load(gate?.failedListRef ?? null);
    expect(saved).not.toHaveProperty('recordIds');
    expect(saved['memory']).not.toHaveProperty('recordIds');

    // A new run (a continue-as-new, a recovery's restart): the records the store read by placement.
    const rebuilt = {
      recordIds: ['reviewer-1', 'producer-2', 'reviewer-3'],
      reviseRecordIds: ['producer-2'],
    };
    const seeded = await continuedRuntime(f.runtime.input, f.runtime.activities, f.runtime.state, {
      'cr/gate': rebuilt,
    });
    expect(seeded.gateRecordsOf('cr/gate')).toEqual(rebuilt);
    const read = await gateState(seeded, gateRow(f), 'cr/gate').read();
    expect(read?.memory.recordIds).toEqual(rebuilt.recordIds);
  });

  it('a gate the progress no longer holds names none; made again, it starts from none', async () => {
    const f = fixture();
    const owner = gateState(f.runtime, gateRow(f), 'cr/gate');
    await owner.configureBudget(3);
    await owner.write(cursorOf(['reviewer-1']));
    // A redo clears the gate from the progress.
    f.runtime.state = clearFor(f.runtime.state, { kind: 'redo', targetStepKey: 'cr/gate' }).state;
    expect(f.runtime.gateRecordsOf('cr/gate')).toEqual({ recordIds: [], reviseRecordIds: [] });
    // An attempt allocated where no gate is held is no gate's.
    f.runtime.noteGateRecord('cr/gate', 'orphan');
    // Entered again: its next round.
    f.runtime.change((state) => {
      state.position.cycle = 1;
      const step = state.steps['cr/gate'];
      if (step !== undefined) step.cycle = 1;
    });
    await owner.configureBudget(3);
    expect(f.runtime.gateRecordsOf('cr/gate')).toEqual({ recordIds: [], reviseRecordIds: [] });
  });
});
