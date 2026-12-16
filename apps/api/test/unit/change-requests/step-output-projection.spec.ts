// Step outputs reach the CR workflow only as a projection (_plans/raise-temporal-limits.md,
// Phase 4): the projection keeps every field the workflow reads of an earlier step's output,
// one CR's reloaded outputs stay small whatever their size, and the planner's whole output is
// loaded inside synthesizePhasesFn by reference.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  hoistedAssuranceLevel,
  hoistedAssurancePinned,
  resolveAssurance,
} from '../../../src/change-requests/core/domain/assurance-level.js';
import {
  projectEvidence,
  projectReviseOutputs,
  projectStepOutput,
  STEP_OUTPUT_FIELDS,
} from '../../../src/change-requests/core/domain/step-output-projection.js';
import { hoistedRouting } from '../../../src/change-requests/core/reconcile/contract-finalize.js';
import { makeCrEvidenceFns } from '../../../src/change-requests/infrastructure/temporal/activities/cr-evidence.js';
import { makeSynthesizePhasesFn } from '../../../src/change-requests/infrastructure/temporal/activities/synthesize-phases.js';
import {
  mapVerdict,
  mapVerdictForHistory,
} from '../../../src/change-requests/infrastructure/temporal/workflows/human-resolver.js';
import { getLogger } from '../../../src/logger.js';
import { workerPortsFromRegistry } from '../../../src/shared/infrastructure/temporal/worker-ports.js';
import { setProjectedControlFixture } from '../../_helpers/cr-state-controls.js';
import {
  buildTestApp,
  resetAllPorts,
  TEST_IDS,
  type TestHarness,
} from '../../integration/_setup.js';

const CR_ID = '00000000-0000-4000-8000-000000000611';
const CORR = 'corr-projection';

const RECORD_BASE = {
  changeRequestId: CR_ID,
  phaseId: null,
  activityType: 'release_planner',
  agentId: null,
  status: 'success',
  attemptNumber: 1,
  maxAttempts: 1,
  inputData: null,
  errorMessage: null,
  correlationId: CORR,
  startedAt: null,
  completedAt: null,
};

function seedCr(harness: TestHarness): void {
  harness.store.changeRequests.set(CR_ID, {
    id: CR_ID,
    repositoryId: TEST_IDS.repositoryId,
    crNumber: 611,
    slug: 'cr-611',
    title: 'projection',
    description: null,
    status: 'planning',
    targetBranch: 'develop',
    autoMerge: true,
    featureBranchName: 'feature/cr-611-cr-611',
    worktreePath: '/fake/wt',
    kind: null,
    prUrl: null,
    createdBy: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    revision: 0,
  });
  setProjectedControlFixture(harness.store, CR_ID, { status: 'planning' });
}

describe('projectStepOutput', () => {
  // The fields the workflow reads of a reloaded output (the Phase 4.1 inventory in the plan):
  // assurance (resolveAssurance, hoistOutput), the one-way door (oneWayDoorSeen) and a legacy
  // depth_overrides source (resolveEffectiveGateConfig).
  // ... and the planner's phase count (retainResult), never its `phases` (plan 2.4).
  it('keeps exactly the fields the workflow reads', () => {
    expect([...STEP_OUTPUT_FIELDS]).toEqual([
      'assuranceLevel',
      'assuranceLevelPinned',
      'oneWayDoor',
      'depth',
      'plannerPhaseCount',
    ]);
  });

  it('keeps every read field and drops the rest', () => {
    const output = {
      assuranceLevel: 3,
      assuranceLevelPinned: true,
      oneWayDoor: true,
      depth: 'deep',
      phases: [{ name: 'one' }],
      prUrl: 'https://example.test/pr/1',
      summary: 'dropped',
      payload: { findings: ['dropped'] },
    };
    expect(projectStepOutput(output)).toEqual({
      assuranceLevel: 3,
      assuranceLevelPinned: true,
      oneWayDoor: true,
      depth: 'deep',
      plannerPhaseCount: 1,
    });
    expect(projectStepOutput({ summary: 'only' })).toEqual({});
    expect(projectStepOutput(null)).toBeNull();
  });

  it('keeps a field the output holds as false or null', () => {
    expect(projectStepOutput({ oneWayDoor: false, depth: null })).toEqual({
      oneWayDoor: false,
      depth: null,
    });
  });

  it('reads every field from forWorkflow first and answers flat', () => {
    const output = {
      shape: 'release_plan',
      summary: 'dropped',
      payload: { phases: [{ name: 'spec, dropped' }] },
      phases: [{ name: 'one' }, { name: 'two' }],
      forWorkflow: {
        assuranceLevel: 3,
        assuranceLevelPinned: true,
        oneWayDoor: true,
        depth: 'full',
        plannerPhaseCount: 2,
        needsDesignChange: false,
        toldParameters: { dropped: true },
      },
    };
    expect(projectStepOutput(output)).toEqual({
      assuranceLevel: 3,
      assuranceLevelPinned: true,
      oneWayDoor: true,
      depth: 'full',
      plannerPhaseCount: 2,
    });
  });

  it('prefers forWorkflow over the top level, a false or null in it included', () => {
    expect(
      projectStepOutput({
        assuranceLevel: 2,
        oneWayDoor: true,
        depth: 'minimal',
        forWorkflow: { assuranceLevel: 3, oneWayDoor: false, depth: null },
      }),
    ).toEqual({ assuranceLevel: 3, oneWayDoor: false, depth: null });
  });

  it('falls back to the top level for a field forWorkflow does not hold', () => {
    expect(
      projectStepOutput({
        assuranceLevel: 1,
        assuranceLevelPinned: true,
        forWorkflow: { oneWayDoor: true },
      }),
    ).toEqual({ assuranceLevel: 1, assuranceLevelPinned: true, oneWayDoor: true });
    // A forWorkflow that is not an object is no part: the record reads as flat.
    expect(projectStepOutput({ assuranceLevel: 2, forWorkflow: 'x' })).toEqual({
      assuranceLevel: 2,
    });
    expect(projectStepOutput({ oneWayDoor: true, forWorkflow: null })).toEqual({
      oneWayDoor: true,
    });
  });

  it('counts the planner phases: the stated count first, a legacy phases array after', () => {
    // A legacy planner record: its top-level `phases`, as retainResult read it.
    expect(projectStepOutput({ phases: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] })).toEqual({
      plannerPhaseCount: 3,
    });
    expect(projectStepOutput({ phases: [] })).toEqual({ plannerPhaseCount: 0 });
    // A phases array under forWorkflow counts too.
    expect(projectStepOutput({ forWorkflow: { phases: [{ name: 'a' }] } })).toEqual({
      plannerPhaseCount: 1,
    });
    // The stated count wins over any array: forWorkflow's, then the top level's.
    expect(
      projectStepOutput({ phases: [{ name: 'a' }], forWorkflow: { plannerPhaseCount: 4 } }),
    ).toEqual({ plannerPhaseCount: 4 });
    expect(projectStepOutput({ phases: [{ name: 'a' }], plannerPhaseCount: 2 })).toEqual({
      plannerPhaseCount: 2,
    });
    expect(
      projectStepOutput({ plannerPhaseCount: 2, forWorkflow: { plannerPhaseCount: 5 } }),
    ).toEqual({ plannerPhaseCount: 5 });
    // A count that is not a count is none; a phases value that is not an array counts nothing.
    expect(
      projectStepOutput({ phases: [{ name: 'a' }], forWorkflow: { plannerPhaseCount: -1 } }),
    ).toEqual({ plannerPhaseCount: 1 });
    expect(projectStepOutput({ plannerPhaseCount: 1.5, phases: 'three' })).toEqual({});
    expect(projectStepOutput({ phases: { length: 3 } })).toEqual({});
  });

  it('is its own fixed point: a projection projects to itself', () => {
    const outputs = [
      { assuranceLevel: 3, phases: [{ name: 'a' }], summary: 's' },
      { forWorkflow: { oneWayDoor: true, plannerPhaseCount: 2 }, depth: 'full' },
      { oneWayDoor: false, depth: null },
      {},
    ];
    for (const output of outputs) {
      const once = projectStepOutput(output);
      expect(projectStepOutput(once)).toEqual(once);
    }
  });

  it('stays small whatever the record holds: phases, payload and prUrl never cross', () => {
    const phases = Array.from({ length: 5000 }, (_, i) => ({
      name: `phase ${String(i)}`,
      description: 'x'.repeat(1000),
    }));
    const projected = projectStepOutput({
      phases,
      prUrl: 'https://example.test/pr/1',
      merged: true,
      payload: { phases },
      forWorkflow: { assuranceLevel: 2, plannerPhaseCount: phases.length, toldParameters: phases },
    });
    expect(projected).toEqual({ assuranceLevel: 2, plannerPhaseCount: 5000 });
    expect(JSON.stringify(projected).length).toBeLessThan(100);
  });

  it('gives the assurance readers the same answer as the whole output', () => {
    const outputs = [
      { assuranceLevel: 2, summary: 'a' },
      { assuranceLevel: 3, assuranceLevelPinned: true, payload: {} },
      { oneWayDoor: true, notes: 'n' },
      { forWorkflow: { assuranceLevel: 1, assuranceLevelPinned: true }, payload: {} },
      null,
    ];
    const projected = outputs.map((output) => projectStepOutput(output));
    expect(resolveAssurance(projected)).toEqual(resolveAssurance(outputs));
    outputs.forEach((output, i) => {
      expect(hoistedAssuranceLevel(projected.at(i) ?? null)).toEqual(hoistedAssuranceLevel(output));
      expect(hoistedAssurancePinned(projected.at(i) ?? null)).toEqual(
        hoistedAssurancePinned(output),
      );
    });
  });
});

// The hosted path (plan 2.4): a finalized contract's non-persistence top-level keys ride the
// verdict signal (`hoistedRouting`) and become the step's output (`mapVerdict`). A `forWorkflow`
// part rides as one nested key; a history's flat routing reads through the projection's fallback.
describe('routing facts on the hosted path', () => {
  const nested = {
    shape: 'structured',
    summary: 's',
    contractId: 'solution_design@1',
    payload: { decisions: [] },
    documents: ['design/design.md'],
    forWorkflow: { oneWayDoor: true, depth: 'full', assuranceLevel: 3 },
  };
  const flat = {
    shape: 'structured',
    summary: 's',
    contractId: 'solution_design@1',
    payload: { decisions: [] },
    documents: ['design/design.md'],
    oneWayDoor: true,
    depth: 'full',
    assuranceLevel: 3,
  };

  it('carries forWorkflow nested in the signal routing', () => {
    expect(hoistedRouting(nested as never)).toEqual({
      forWorkflow: { oneWayDoor: true, depth: 'full', assuranceLevel: 3 },
    });
  });

  it('projects a nested and a flat routing to the same facts, for every outcome', () => {
    for (const outcome of ['approved', 'rejected', 'completed'] as const) {
      const fromNested = mapVerdict({
        activityType: 'solution_architect',
        phaseId: null,
        outcome,
        routing: hoistedRouting(nested as never),
      });
      const fromFlat = mapVerdict({
        activityType: 'solution_architect',
        phaseId: null,
        outcome,
        routing: hoistedRouting(flat as never),
      });
      expect(projectStepOutput(fromNested.outputData)).toEqual({
        oneWayDoor: true,
        depth: 'full',
        assuranceLevel: 3,
      });
      expect(projectStepOutput(fromNested.outputData)).toEqual(
        projectStepOutput(fromFlat.outputData),
      );
    }
  });
});

describe('projectEvidence', () => {
  it("projects a saved step result's output and keeps every other field", () => {
    const payload = {
      result: {
        status: 'success',
        activityRecordIds: ['r1'],
        outputData: { assuranceLevel: 3, phases: [{ name: 'dropped' }] },
      },
      recordIds: ['r1'],
    };
    expect(projectEvidence(payload)).toEqual({
      result: {
        status: 'success',
        activityRecordIds: ['r1'],
        outputData: { assuranceLevel: 3, plannerPhaseCount: 1 },
      },
      recordIds: ['r1'],
    });
  });

  it("projects a saved level record's forWorkflow part flat, and no phases", () => {
    const payload = {
      result: {
        status: 'success',
        activityRecordIds: ['r1'],
        outputData: {
          phases: [{ name: 'dropped' }, { name: 'dropped' }],
          forWorkflow: { oneWayDoor: true, plannerPhaseCount: 2 },
        },
      },
      recordIds: ['r1'],
    };
    expect(projectEvidence(payload)).toEqual({
      result: {
        status: 'success',
        activityRecordIds: ['r1'],
        outputData: { oneWayDoor: true, plannerPhaseCount: 2 },
      },
      recordIds: ['r1'],
    });
  });

  it("keeps a gate's latest revise output whole, projects the earlier ones and keeps decisions", () => {
    const decided = [['v', { outputData: { decision: 'rejected', comments: 'kept' } }]];
    const failedList = {
      memory: {
        cycle: 3,
        reviseOutputs: [
          { assuranceLevel: 2, design: 'round one' },
          { oneWayDoor: true, design: 'round two' },
          { design: 'latest, whole' },
        ],
      },
      decided,
      recordIds: ['r1'],
    };
    expect(projectEvidence(failedList)).toEqual({
      memory: {
        cycle: 3,
        reviseOutputs: [{ assuranceLevel: 2 }, { oneWayDoor: true }, { design: 'latest, whole' }],
      },
      decided,
      recordIds: ['r1'],
    });
  });

  it('leaves a payload with neither a step result nor revise outputs as saved', () => {
    const waiting = { executed: { result: { status: 'waiting', outputData: null } } };
    expect(projectEvidence(waiting)).toBe(waiting);
  });

  it('projectReviseOutputs keeps the last whole and an empty list empty', () => {
    expect(projectReviseOutputs([])).toEqual([]);
    expect(projectReviseOutputs([null, { depth: 'deep', body: 'x' }])).toEqual([
      null,
      { depth: 'deep', body: 'x' },
    ]);
    expect(projectReviseOutputs([{ depth: 'deep', body: 'x' }, null])).toEqual([
      { depth: 'deep' },
      null,
    ]);
  });

  it('keeps a null output null', () => {
    expect(projectEvidence({ result: { status: 'failed', outputData: null } })).toEqual({
      result: { status: 'failed', outputData: null },
    });
  });
});

describe('loadStepOutputsFn and synthesizePhasesFn', () => {
  let harness: TestHarness;

  beforeEach(() => {
    harness = buildTestApp();
    seedCr(harness);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    resetAllPorts();
  });

  it('a record with a 10 MB output yields a result under 1 KB', async () => {
    const ports = workerPortsFromRegistry();
    const [record] = await ports.activityRecords.insertMany([
      {
        ...RECORD_BASE,
        outputData: { assuranceLevel: 2, oneWayDoor: true, blob: 'x'.repeat(10_000_000) },
      },
    ]);
    if (record === undefined) throw new Error('fixture record missing');
    const loaded = await makeCrEvidenceFns(ports).loadStepOutputsFn({
      changeRequestId: CR_ID,
      steps: [{ key: 'cr/solution_architect', run: 1, acceptedRecordId: record.id }],
      correlationId: CORR,
    });
    expect(loaded).toEqual([
      {
        key: 'cr/solution_architect',
        activityRecordId: record.id,
        outputData: { assuranceLevel: 2, oneWayDoor: true },
      },
    ]);
    expect(JSON.stringify(loaded).length).toBeLessThan(1024);
  });

  // B-20: an accepted attempt with no row is logged and skipped, never thrown — thrown, the
  // retry-forever policy retried it forever and the change request hung (one-cr-store 5.3, 5.5).
  it('an accepted attempt with no row: the outputs it has, a warning, no throw', async () => {
    const ports = workerPortsFromRegistry();
    const [record] = await ports.activityRecords.insertMany([
      { ...RECORD_BASE, outputData: { assuranceLevel: 1 } },
    ]);
    if (record === undefined) throw new Error('fixture record missing');
    const warned: { msg: string; fields: Record<string, unknown> }[] = [];
    vi.spyOn(getLogger(), 'warn').mockImplementation(((
      fields: Record<string, unknown>,
      msg: string,
    ) => {
      warned.push({ msg, fields });
    }) as unknown as ReturnType<typeof getLogger>['warn']);
    const stray = '00000000-0000-4000-8000-00000000dead';
    const loaded = await makeCrEvidenceFns(ports).loadStepOutputsFn({
      changeRequestId: CR_ID,
      steps: [
        { key: 'cr/release_planner', run: 1, acceptedRecordId: stray },
        { key: 'cr/solution_architect', run: 1, acceptedRecordId: record.id },
      ],
      correlationId: CORR,
    });
    expect(loaded).toEqual([
      {
        key: 'cr/solution_architect',
        activityRecordId: record.id,
        outputData: { assuranceLevel: 1 },
      },
    ]);
    expect(warned).toEqual([
      {
        msg: 'cr_evidence.step_output.record_missing',
        fields: {
          changeRequestId: CR_ID,
          activityRecordId: stray,
          stepKey: 'cr/release_planner',
          run: 1,
          reason: 'missing',
        },
      },
    ]);
  });

  it("a planner record's 10 MB phases cross as their count alone, flat or under forWorkflow", async () => {
    const ports = workerPortsFromRegistry();
    const phases = Array.from({ length: 1000 }, (_, i) => ({
      name: `phase ${String(i)}`,
      description: 'x'.repeat(10_000),
    }));
    const [legacy, level] = await ports.activityRecords.insertMany([
      { ...RECORD_BASE, outputData: { phases, prUrl: 'https://example.test/pr/1' } },
      {
        ...RECORD_BASE,
        outputData: {
          phases,
          payload: { phases },
          forWorkflow: { assuranceLevel: 3, plannerPhaseCount: phases.length },
        },
      },
    ]);
    if (legacy === undefined || level === undefined) throw new Error('fixture records missing');
    const loaded = await makeCrEvidenceFns(ports).loadStepOutputsFn({
      changeRequestId: CR_ID,
      steps: [
        { key: 'cr/release_planner', run: 1, acceptedRecordId: legacy.id },
        { key: 'cr/plan', run: 1, acceptedRecordId: level.id },
      ],
      correlationId: CORR,
    });
    expect(loaded).toEqual([
      {
        key: 'cr/release_planner',
        activityRecordId: legacy.id,
        outputData: { plannerPhaseCount: 1000 },
      },
      {
        key: 'cr/plan',
        activityRecordId: level.id,
        outputData: { assuranceLevel: 3, plannerPhaseCount: 1000 },
      },
    ]);
    expect(JSON.stringify(loaded).length).toBeLessThan(1024);
  });

  it('loadCrEvidenceFn returns a saved 10 MB step result under 1 KB and the store keeps it whole', async () => {
    const ports = workerPortsFromRegistry();
    const output = { assuranceLevel: 2, blob: 'x'.repeat(10_000_000) };
    const saved = await ports.crEvidence.save({
      changeRequestId: CR_ID,
      generation: harness.store.crProjections.get(CR_ID)?.generation ?? 0,
      key: 'epoch:0:seq:2:1',
      kind: 'record_bundle',
      payload: {
        result: { status: 'success', activityRecordIds: ['r1'], outputData: output },
        recordIds: ['r1'],
      },
    });
    const loaded = await makeCrEvidenceFns(ports).loadCrEvidenceFn({
      changeRequestId: CR_ID,
      id: saved.id,
      correlationId: CORR,
    });
    expect(loaded).toEqual({
      result: { status: 'success', activityRecordIds: ['r1'], outputData: { assuranceLevel: 2 } },
      recordIds: ['r1'],
    });
    expect(JSON.stringify(loaded).length).toBeLessThan(1024);
    const stored = await ports.crEvidence.load(CR_ID, saved.id);
    expect((stored['result'] as { outputData: unknown }).outputData).toEqual(output);
  });

  it('synthesizePhasesFn given the record id produces the same phases as given the output', async () => {
    const ports = workerPortsFromRegistry();
    const output = {
      phases: [{ name: 'first', description: 'one' }, { name: 'second' }],
      summary: 'plan',
    };
    const [record] = await ports.activityRecords.insertMany([
      { ...RECORD_BASE, outputData: output },
    ]);
    if (record === undefined) throw new Error('fixture record missing');
    const synthesize = makeSynthesizePhasesFn(ports);

    const byOutput = await synthesize({
      correlationId: CORR,
      changeRequestId: CR_ID,
      producerOutput: output,
    });
    const byRef = await synthesize({
      correlationId: CORR,
      changeRequestId: CR_ID,
      producer: { activityRecordId: record.id, resultRef: null },
    });

    expect(byOutput.map((p) => [p.phaseNumber, p.phaseName, p.description])).toEqual([
      [1, 'first', 'one'],
      [2, 'second', null],
    ]);
    expect(byRef).toEqual(byOutput);
  });

  it("synthesizePhasesFn reads a step's record bundle result before its record, as hydrate does", async () => {
    const ports = workerPortsFromRegistry();
    // A person's result replaced the record's output: the bundle holds what the step delivered.
    const [record] = await ports.activityRecords.insertMany([
      { ...RECORD_BASE, outputData: { phases: [{ name: 'record' }] } },
    ]);
    if (record === undefined) throw new Error('fixture record missing');
    const bundle = await ports.crEvidence.save({
      changeRequestId: CR_ID,
      generation: harness.store.crProjections.get(CR_ID)?.generation ?? 0,
      key: 'epoch:0:seq:1:1',
      kind: 'record_bundle',
      payload: {
        result: {
          status: 'success',
          activityRecordIds: [record.id],
          outputData: { phases: [{ name: 'bundled' }] },
        },
        recordIds: [record.id],
      },
    });

    const rows = await makeSynthesizePhasesFn(ports)({
      correlationId: CORR,
      changeRequestId: CR_ID,
      producer: { activityRecordId: record.id, resultRef: { id: bundle.id } },
    });

    expect(rows.map((p) => p.phaseName)).toEqual(['bundled']);
  });

  it('synthesizePhasesFn refuses a record that is not the change request’s', async () => {
    await expect(
      makeSynthesizePhasesFn(workerPortsFromRegistry())({
        correlationId: CORR,
        changeRequestId: CR_ID,
        producer: { activityRecordId: 'no-such-record', resultRef: null },
      }),
    ).rejects.toThrow('not found');
  });
});

describe('accepted submission completion handoff', () => {
  const message = {
    activityType: 'developer',
    phaseId: null,
    outcome: 'completed' as const,
    routing: {
      completionPark: {
        assessmentDigest: 'digest',
        reason: 'Dependencies could not be installed',
        parkOutcome: { kind: 'failure', reason: 'environment' },
      },
    },
  };
  it('keeps the accepted report blocked with its exact supported recovery action', () => {
    expect(mapVerdict(message)).toMatchObject({
      status: 'blocked',
      errorMessage: 'Dependencies could not be installed',
      parkOutcome: { kind: 'failure', reason: 'environment' },
      outputData: { completionPark: message.routing.completionPark },
    });
  });
  it('records the compatibility marker only when the new compact handoff is present', () => {
    const markers: string[] = [];
    const patched = (id: string) => {
      markers.push(id);
      return true;
    };
    expect(mapVerdictForHistory({ ...message, routing: {} }, patched)).toMatchObject({
      status: 'success',
    });
    expect(markers).toEqual([]);
    expect(mapVerdictForHistory(message, patched)).toMatchObject({ status: 'blocked' });
    expect(markers).toEqual(['completion-finalization-handoff']);
    expect(mapVerdictForHistory(message, () => false)).toMatchObject({ status: 'success' });
  });
  it('refuses unreadable handoff metadata and preserves pre-marker signal interpretation', () => {
    expect(
      mapVerdict({ ...message, routing: { completionPark: { reason: 'bad' } } }),
    ).toMatchObject({
      status: 'blocked',
      parkOutcome: { kind: 'failure', reason: 'ownership' },
    });
    expect(mapVerdict(message, false)).toMatchObject({
      status: 'success',
      outputData: { interactive: true },
    });
  });
});
