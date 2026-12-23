// Suite: unit (vitest project `default`, no Docker).
// The workflow's run and rounds (_plans/activity-data-model.md, Phase 2): `CrProgressState.run` from the
// start, `CrProgressState.rounds` bumped exactly where a step begins a cycle of work, the seed rules of a
// start-over, a continuation and a later-step recovery, and the placement an activity is told.
// Driven through `StateRuntime` and the workflow's own gate loop on scripted results; the full
// workflow (an in-run redo, a recovery, a start-over, phases) is test/sim/run-rounds.sim.spec.ts,
// a panel's seats test/sim/design-panel.sim.spec.ts.

import type { CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type {
  CrWorkflowInput,
  ExecuteActivityInput,
} from '../../../../src/change-requests/core/domain/inputs.js';
import type { WorkflowStepRow } from '../../../../src/change-requests/core/domain/workflow.js';
import {
  clearedStepPrefixes,
  clearRedoRounds,
} from '../../../../src/change-requests/core/state/clearing-scope.js';
import { clearFor } from '../../../../src/change-requests/core/state/index.js';
import {
  runPlacement,
  seedRun,
} from '../../../../src/change-requests/infrastructure/temporal/workflows/run-rounds.js';
import { activityState } from '../../../../src/change-requests/infrastructure/temporal/workflows/state-gate.js';
import {
  type EvidenceActivities,
  StateRuntime,
} from '../../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import { runGateWithAccounting as runGateCycle } from '../../../_helpers/gate-accounting.js';
import { continuedRuntime, memoryProgress } from '../../../_helpers/memory-progress.js';

const GATE: Extract<WorkflowStepRow, { kind: 'gate_cycle' }> = {
  id: 'gate',
  stepIndex: 0,
  nextStepIndex: null,
  kind: 'gate_cycle',
  activityType: null,
  config: {
    producerActivityType: 'producer',
    validatorActivityTypes: ['reviewer'],
    maxCycles: 5,
    approvalPolicy: 'all',
    onBlock: 'notify_human',
    statusOnEntry: 'design_review',
  },
};

function workflowInput(over: Partial<CrWorkflowInput> = {}): CrWorkflowInput {
  const definition = {
    id: 'def',
    name: 'test',
    kind: 'cr' as const,
    version: 1,
    scopeLevel: 'global' as const,
    scopeId: null,
    steps: [GATE],
  };
  return {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, id: 'phase', kind: 'phase', steps: [] },
    scopeContext: {
      changeRequestId: 'cr',
      repositoryId: 'repo',
      repositoryName: 'repo',
      projectId: 'p',
      projectName: 'p',
      productId: 'p',
      productName: 'p',
      customerId: 'c',
      customerName: 'c',
      clientId: 'c',
      clientName: 'c',
    },
    ...over,
  };
}

function activities(stored?: CrProgressState): EvidenceActivities {
  const evidence = new Map<string, Record<string, unknown>>();
  return {
    ...memoryProgress(stored),
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, structuredClone(payload));
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(structuredClone(evidence.get(id) ?? {})),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
}

// A run that continues the progress the store holds (a continue-as-new, a recovery): its input
// carries ids only, the store holds `stored`, and the run reads it first (one-cr-store 8.3).
async function continued(input: CrWorkflowInput, stored: CrProgressState): Promise<StateRuntime> {
  const runtime = new StateRuntime({ ...input, continues: true }, activities(stored));
  await runtime.start();
  return runtime;
}

// The workflow's `enterStep` for the gate: running, cycle at least 1, the position on it.
function enterGate(runtime: StateRuntime): void {
  runtime.change((state) => {
    const step = state.steps['cr/gate'];
    if (step === undefined) throw new Error('no gate step');
    step.status = 'running';
    step.cycle = Math.max(1, step.cycle);
    state.position = {
      ...state.position,
      crStepKey: 'cr/gate',
      crStepIndex: 0,
      activityType: null,
      cycle: step.cycle,
      gateAt: state.gates['cr/gate']?.at ?? null,
    };
  });
}

type Told = Pick<ExecuteActivityInput, 'run' | 'placement' | 'openedBy' | 'redoRequestId'> & {
  activityType: string;
  cycle: number | undefined;
};

// Runs the gate; the reviewer gives `verdicts` in turn. Each call records what the workflow's
// `withRecordIdentity` would tell it (`runPlacement` on the state at dispatch).
async function runGate(runtime: StateRuntime, verdicts: string[]): Promise<Told[]> {
  const told: Told[] = [];
  let serial = 0;
  const exec = (call: ExecuteActivityInput) => {
    told.push({
      activityType: call.activityType,
      cycle: call.cycle,
      ...runPlacement(runtime.state, runtime.implStepId, call.cycle),
    });
    serial += 1;
    const decision = call.activityType === 'reviewer' ? verdicts.shift() : undefined;
    return Promise.resolve({
      activityRecordId: `${call.activityType}-${String(serial)}`,
      result: {
        status: 'success' as const,
        outputData: { shape: 'system_result', summary: 'fixture', decision },
        artifacts: [],
      },
    });
  };
  await runGateCycle(
    activityState(runtime, GATE),
    GATE,
    exec as never,
    () => Promise.resolve(),
    {
      awaitVerdict: () => Promise.reject(new Error('no person')),
      clearVerdicts: () => {
        /* no person in these runs */
      },
    },
    () => true,
  );
  return told;
}

function compact(told: readonly Told[]) {
  return told.map((call) => ({
    activityType: call.activityType,
    cycle: call.cycle,
    run: call.run,
    round: call.placement?.at(-1)?.round,
    gateCycle: call.placement?.at(-1)?.gateCycle,
    openedBy: call.openedBy,
    redoRequestId: call.redoRequestId,
  }));
}

function applyRedo(runtime: StateRuntime): void {
  const prior = runtime.state;
  const cleared = clearFor(prior, { kind: 'redo', targetStepKey: 'cr/gate' });
  clearRedoRounds(cleared.state, clearedStepPrefixes(prior, cleared.effects.invalidatedStepKeys));
  runtime.state = cleared.state;
}

describe('run and rounds in the workflow state (activity-data-model 2.1–2.3)', () => {
  it('a fresh state is run 1 (or the start’s run) with no round begun', () => {
    expect(new StateRuntime(workflowInput(), activities()).state).toMatchObject({
      run: 1,
      rounds: {},
    });
    expect(new StateRuntime(workflowInput({ run: 3 }), activities()).state.run).toBe(3);
  });

  it('a send-back opens round 2; a redo starts at round 1 and can revise normally', async () => {
    const runtime = new StateRuntime(workflowInput(), activities());
    enterGate(runtime);
    expect(runtime.state.rounds).toEqual({ gate: 1 });

    const first = await runGate(runtime, ['rejected', 'approved']);
    expect(compact(first)).toEqual([
      {
        activityType: 'reviewer',
        cycle: 1,
        run: 1,
        round: 1,
        gateCycle: 1,
        openedBy: 'first',
        redoRequestId: undefined,
      },
      {
        activityType: 'producer',
        cycle: 2,
        run: 1,
        round: 2,
        gateCycle: 2,
        openedBy: 'send_back',
        redoRequestId: undefined,
      },
      {
        activityType: 'reviewer',
        cycle: 2,
        run: 1,
        round: 2,
        gateCycle: 2,
        openedBy: 'send_back',
        redoRequestId: undefined,
      },
    ]);
    expect(runtime.state.rounds).toEqual({ gate: 2 });

    applyRedo(runtime);
    expect(runtime.state.steps['cr/gate']?.cycle).toBe(0);
    expect(runtime.state.rounds).toEqual({});
    enterGate(runtime);
    expect(runtime.state.steps['cr/gate']?.cycle).toBe(1);
    expect(runtime.state.rounds).toEqual({ gate: 1 });

    const redone = await runGate(runtime, ['rejected', 'approved']);
    expect(compact(redone)).toEqual([
      {
        activityType: 'reviewer',
        cycle: 1,
        run: 1,
        round: 1,
        gateCycle: 1,
        openedBy: 'first',
        redoRequestId: undefined,
      },
      {
        activityType: 'producer',
        cycle: 2,
        run: 1,
        round: 2,
        gateCycle: 2,
        openedBy: 'send_back',
        redoRequestId: undefined,
      },
      {
        activityType: 'reviewer',
        cycle: 2,
        run: 1,
        round: 2,
        gateCycle: 2,
        openedBy: 'send_back',
        redoRequestId: undefined,
      },
    ]);
    expect(runtime.state.roundRedos).toBeUndefined();
  });

  it('clears a phase suffix without losing the earlier steps or another phase', () => {
    const { state } = new StateRuntime(workflowInput(), activities());
    state.rounds = {
      implementation: 1,
      'implementation/phase-1': 1,
      'implementation/phase-1/design': 2,
      'implementation/phase-2': 1,
      'implementation/phase-2/plan': 1,
      'implementation/phase-2/design': 4,
      'implementation/phase-2/review': 4,
      final: 1,
    };
    clearRedoRounds(state, ['phase-2--design', 'phase-2--review', 'final']);
    expect(state.rounds).toEqual({
      implementation: 1,
      'implementation/phase-1': 1,
      'implementation/phase-1/design': 2,
      'implementation/phase-2/plan': 1,
    });
  });

  it('a placement names the step, its round and its gate cycle', async () => {
    const runtime = new StateRuntime(workflowInput(), activities());
    enterGate(runtime);
    const [call] = await runGate(runtime, ['approved']);
    expect(call?.placement).toEqual([
      {
        stepKey: 'gate',
        phaseNumber: null,
        stepIndex: 0,
        kind: 'gate_cycle',
        round: 1,
        gateCycle: 1,
        phaseId: null,
        openedBy: 'first',
      },
    ]);
  });

  it('a re-entry that begins no new cycle — a resume, a continue-as-new — opens no round', async () => {
    const runtime = new StateRuntime(workflowInput(), activities());
    enterGate(runtime);
    enterGate(runtime);
    expect(runtime.state.rounds).toEqual({ gate: 1 });
    // A continue-as-new hands the same input and the state on.
    const next = await continued(runtime.input, structuredClone(runtime.state));
    enterGate(next);
    expect(next.state.run).toBe(1);
    expect(next.state.rounds).toEqual({ gate: 1 });
    const told = await runGate(next, ['approved']);
    expect(compact(told)[0]).toMatchObject({ round: 1, openedBy: 'first' });
  });

  it('a state from before run history is told nothing and counts no round', async () => {
    const runtime = new StateRuntime(workflowInput(), activities());
    const legacy: CrProgressState = structuredClone(runtime.state);
    delete legacy.run;
    delete legacy.rounds;
    const seeded = await continued(runtime.input, legacy);
    enterGate(seeded);
    expect(seeded.state.rounds).toBeUndefined();
    expect(runPlacement(seeded.state, null, 1)).toEqual({});
  });
});

// A state whose gate was entered once, in run `run`.
function entered(run: number): CrProgressState {
  const runtime = new StateRuntime(workflowInput({ run }), activities());
  enterGate(runtime);
  return structuredClone(runtime.state);
}

// Recovery's seed: the state cleared from the gate (the first step) into the next generation.
function cleared(state: CrProgressState): CrProgressState {
  return clearFor(state, {
    kind: 'recover_restart',
    targetStepKey: 'cr/gate',
    reservedGeneration: state.generation + 1,
  }).state;
}

describe('the seed of a start (activity-data-model 2.3)', () => {
  it('a continuation and a later-step recovery keep the seed’s run and rounds', async () => {
    const state = entered(2);
    expect(seedRun({}, structuredClone(state))).toMatchObject({ run: 2, rounds: { gate: 1 } });
    expect(seedRun({ run: 2 }, structuredClone(state))).toMatchObject({
      run: 2,
      rounds: { gate: 1 },
    });
    // Recovery's cleared seed in the same run: rounds kept, so the re-entry is round 2.
    const recovery = await continued(workflowInput({ run: 2, generation: 1 }), cleared(state));
    enterGate(recovery);
    expect(recovery.state).toMatchObject({ run: 2, rounds: { gate: 2 } });
    expect(runPlacement(recovery.state, null, 1)).toMatchObject({ run: 2, openedBy: 'redo' });
  });

  it('a start-over takes the new run and starts the rounds empty, exactly once', async () => {
    const over = cleared(entered(1));
    const runtime = await continued(workflowInput({ run: 2, generation: 1 }), over);
    expect(runtime.state).toMatchObject({ run: 2, rounds: {} });
    enterGate(runtime);
    expect(runtime.state.rounds).toEqual({ gate: 1 });
    // Its continue-as-new (same input, its own state) is a continuation, not a second start-over.
    const next = await continued(runtime.input, structuredClone(runtime.state));
    expect(next.state).toMatchObject({ run: 2, rounds: { gate: 1 } });
  });

  it('refuses a start whose run disagrees with its seed', async () => {
    const state = entered(2);
    // An earlier run than the seed's.
    await expect(continued(workflowInput({ run: 1 }), state)).rejects.toThrow(
      /seed run 2 does not match/,
    );
    // A later run on a seed that was not cleared from the first step.
    await expect(continued(workflowInput({ run: 3 }), state)).rejects.toThrow(
      /seed run 2 does not match/,
    );
  });

  it('a seed from before run history takes the start’s run; its rounds start only when it is cleared', () => {
    const legacy = entered(1);
    delete legacy.run;
    delete legacy.rounds;
    expect(seedRun({ run: 4 }, structuredClone(legacy))).toMatchObject({ run: 4 });
    expect(seedRun({ run: 4 }, structuredClone(legacy)).rounds).toBeUndefined();
    expect(seedRun({ run: 4 }, cleared(legacy))).toMatchObject({ run: 4, rounds: {} });
    expect(seedRun({}, structuredClone(legacy)).run).toBeUndefined();
  });
});

describe('a new run reads each accepted attempt by its placement (one-cr-store 8.4)', () => {
  it('restores just the accepted producer round when exhaustion has opened the following round', async () => {
    const input = workflowInput({ run: 2 });
    input.definition = {
      ...input.definition,
      steps: [
        GATE,
        {
          id: 'producer',
          stepIndex: 1,
          nextStepIndex: null,
          kind: 'activity',
          activityType: 'producer',
          config: {},
        },
      ],
    };
    const runtime = new StateRuntime(input, activities());
    enterGate(runtime);
    await runGate(
      runtime,
      Array.from({ length: 5 }, () => 'rejected'),
    );
    const id = runtime.state.steps['cr/producer']?.deliveryRecordRef?.id;
    if (id === undefined) throw new Error('no accepted revision');
    expect(runtime.state.rounds?.['gate']).toBe(6);
    const asked: unknown[] = [];
    const records = runtime.gateRecordsOf('cr/gate');
    const restored = await continuedRuntime(
      input,
      {
        ...runtime.activities,
        loadStepOutputsFn: ({ steps }) => {
          asked.push(...steps);
          return Promise.resolve([
            { key: 'cr/producer', activityRecordId: id, outputData: { assuranceLevel: 3 } },
          ]);
        },
      },
      runtime.state,
      {
        'cr/gate': {
          ...records,
          reviseRecordIds: [...records.reviseRecordIds, 'not-accepted'],
          acceptedRevise: { producerKey: 'cr/producer', recordId: id, round: 5 },
        },
      },
    );
    await restored.hydrate();
    expect(asked).toEqual([
      {
        key: 'cr/producer',
        run: 2,
        generation: 0,
        acceptedRecordId: id,
        places: [{ stepKey: 'gate', round: 5 }],
      },
    ]);
    expect(restored.gateRecordsOf('cr/gate').reviseRecordIds.at(-1)).toBe(id);
    expect(restored.outputs.get('cr/producer')).toEqual({ assuranceLevel: 3 });
    const gate = activityState(restored, GATE).durableGate;
    const ref = restored.state.gates['cr/gate']?.failedListRef;
    if (gate === undefined || !ref) throw new Error('no gate cursor');
    await expect(gate.read()).resolves.toMatchObject({
      cycle: 6,
      at: 'revise',
      memory: { producerDeliveryRecordId: id },
    });
    restored.evidence.set(ref.id, { memory: { producerDeliveryRecordId: 'superseded' } });
    await expect(gate.read()).rejects.toThrow('superseded revision evidence');
  });

  it('asks for the step’s run, its own latest round and its gate’s latest round', async () => {
    const PRODUCER: WorkflowStepRow = {
      id: 'producer',
      stepIndex: 0,
      nextStepIndex: 1,
      kind: 'activity',
      activityType: 'producer',
      config: {},
    };
    const input = workflowInput({ run: 2 });
    input.definition = { ...input.definition, steps: [PRODUCER, { ...GATE, stepIndex: 1 }] };
    const asked: unknown[] = [];
    const runtime = new StateRuntime(input, {
      ...activities(),
      loadStepOutputsFn: (query) => {
        asked.push(query.steps);
        return Promise.resolve([]);
      },
    });
    runtime.change((state) => {
      const producer = state.steps['cr/producer'];
      if (producer === undefined) throw new Error('no producer step');
      producer.status = 'success';
      producer.cycle = 1;
      producer.deliveryRecordRef = { kind: 'activity_record', id: 'revise-3' };
      state.rounds = { producer: 1, gate: 3 };
    });
    await runtime.hydrate();
    // The rounds as the progress holds them (the change itself opened the producer's next one).
    const own = runtime.state.rounds?.['producer'];
    expect(own).toBeGreaterThan(0);
    expect(asked).toEqual([
      [
        {
          key: 'cr/producer',
          run: 2,
          acceptedRecordId: 'revise-3',
          places: [
            { stepKey: 'producer', round: own },
            { stepKey: 'gate', round: 3 },
          ],
        },
      ],
    ]);
  });
});
