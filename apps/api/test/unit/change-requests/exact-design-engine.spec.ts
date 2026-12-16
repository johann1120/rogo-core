import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { planReviewContract } from '../../../src/change-requests/core/activities/plan-review/contract.js';
import type { DesignCorrectionExecution } from '../../../src/change-requests/core/domain/design-correction.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { reviseOf } from '../../../src/change-requests/core/review-protocol/revise-base.js';
import {
  createEngine,
  createFinalizeHost,
  createNullHost,
  getStructuredContract,
} from '../../../src/change-requests/core/structured-contract/index.js';
import { obligationDigest } from '../../../src/governance/core/obligation-ledger/extract.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import {
  registerCoChangeIndex,
  resetCoChangeIndex,
} from '../../../src/governance/core/ports/CoChangeIndex.port.js';
import {
  registerDecisionMemory,
  resetDecisionMemory,
} from '../../../src/governance/core/ports/DecisionMemory.port.js';
import { FakeActivityRecordRepository } from '../../../src/shared/core/ports/__fakes__/FakeActivityRecordRepository.js';
import { FakeArtifactPersister } from '../../../src/shared/core/ports/__fakes__/FakeArtifactPersister.js';
import { FakeAuditEmitter } from '../../../src/shared/core/ports/__fakes__/FakeAuditEmitter.js';
import { FakeCoChangeIndex } from '../../../src/shared/core/ports/__fakes__/FakeCoChangeIndex.js';
import { FakeDecisionMemory } from '../../../src/shared/core/ports/__fakes__/FakeDecisionMemory.js';
import { FakeReviewFollowUps } from '../../../src/shared/core/ports/__fakes__/FakeReviewFollowUps.js';
import { specRunTools } from '../../_helpers/run-tools.js';
import { TestStepComments } from '../../_helpers/store-records.js';
import {
  BASE,
  baseRef,
  FAILED,
  FAILED_ID,
  type ReviseWorld,
  RUN,
  reviseDesignContract,
  reviseWorld,
  runContext,
} from './_revise-fixture.js';

let world: ReviseWorld;
const stepKey = 'default-cr-2--solution_architect/cycle-2';
function correction(): DesignCorrectionExecution {
  return {
    operationKey: 'retained-correction',
    base: {
      stepKey: 'cr/default-cr-2',
      activityType: 'solution_architect',
      recordId: BASE,
      payloadDigest: world.digest,
      ledgerDigest: null,
    },
  };
}
function engine() {
  return createEngine({
    ...specRunTools(),
    persister: new FakeArtifactPersister(world.store),
    comments: new TestStepComments(world.store),
    audit: new FakeAuditEmitter(),
    reviewProtocol: {
      history: new FakeActivityRecordRepository(world.store),
      followUps: new FakeReviewFollowUps(),
      definitionOf: () =>
        Promise.resolve({
          cr: buildDefaultDefinition('cr'),
          phase: buildDefaultDefinition('phase'),
        }),
    },
  });
}
beforeEach(async () => {
  registerDecisionMemory(new FakeDecisionMemory());
  registerCoChangeIndex(new FakeCoChangeIndex());
  world = await reviseWorld();
  const own = world.store.activityRecords.get(RUN);
  if (own === undefined) throw new Error('Missing run fixture');
  world.store.activityRecords.set(RUN, {
    ...own,
    inputData: { ...own.inputData, stepKey, designCorrection: correction() },
  });
});
afterEach(() => {
  world.cleanup();
  resetDecisionMemory();
  resetCoChangeIndex();
});
const context = () => runContext(world, { stepKey, designCorrection: correction() });
function goalsEdit() {
  return {
    op: 'replace' as const,
    part: 'goals',
    value: [...(world.base['goals'] as string[]), 'Name the entry point callers use.'],
  };
}

describe('exact correction merge outside a cycling gate', () => {
  it('prepares the required accepted base on a reopened standalone author', async () => {
    const contract = await reviseDesignContract();
    const prepared = await engine().prepare(
      { contract, activityRole: 'designer' },
      createNullHost('full'),
      context(),
    );
    expect(reviseOf(prepared.gateContext)).toMatchObject({
      baseRecordId: BASE,
      baseDigest: world.digest,
      basePayload: world.base,
      failedList: FAILED,
    });
  });
  it('restores the same required base from the persisted current run when a hosted caller has no execute input', async () => {
    const contract = await reviseDesignContract();
    const hosted = runContext(world, { stepKey });
    const prepared = await engine().prepare(
      { contract, activityRole: 'designer' },
      createNullHost('full'),
      hosted,
    );
    expect(reviseOf(prepared.gateContext)?.baseRecordId).toBe(BASE);
  });
  it.each([
    'null',
    'finalize',
  ] as const)('the %s host merges only the target change onto the exact retained base', async (kind) => {
    const contract = await reviseDesignContract();
    const host =
      kind === 'null'
        ? createNullHost('dispute')
        : createFinalizeHost({
            base: baseRef(world),
            edits: [goalsEdit()],
            fixes: [{ part: 'goals', entries: [FAILED_ID], reason: 'Names the entry point.' }],
          });
    const outcome = await engine().runActivity(
      { contract, activityRole: 'designer' },
      host,
      context(),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    const payload = world.store.activityRecords.get(RUN)?.outputData?.['payload'] as Record<
      string,
      unknown
    >;
    expect(payload['goals']).not.toEqual(world.base['goals']);
    if (kind === 'finalize')
      expect(payload['goals']).toContain('Name the entry point callers use.');
    expect(payload['nonGoals']).toEqual(world.base['nonGoals']);
  });
  it('missing required base refuses preparation before a host can submit a whole payload', async () => {
    world.store.activityRecords.delete(BASE);
    const contract = await reviseDesignContract();
    await expect(
      engine().prepare({ contract, activityRole: 'designer' }, createNullHost('full'), context()),
    ).rejects.toThrow(/exact accepted delivery/);
  });
  it('mismatched persisted correction identity refuses preparation', async () => {
    const contract = await reviseDesignContract();
    await expect(
      engine().prepare({ contract, activityRole: 'designer' }, createNullHost('full'), {
        ...context(),
        designCorrection: { ...correction(), operationKey: 'foreign-op' },
      }),
    ).rejects.toThrow(/contradict/);
  });
  it('an answered retry preserves its source correction base despite a newer accepted design record', async () => {
    const accepted = world.store.activityRecords.get(BASE);
    const own = world.store.activityRecords.get(RUN);
    if (accepted === undefined || own === undefined) throw new Error('Missing fixture');
    world.store.activityRecords.set('newer', {
      ...accepted,
      id: 'newer',
      completedAt: new Date('2026-10-24T00:00:00Z'),
      outputData: {
        ...accepted.outputData,
        payload: { ...world.base, goals: ['Tempting latest output'] },
      },
    });
    world.store.activityRecords.set('answered', {
      ...own,
      id: 'answered',
      inputData: { ...own.inputData, answerTo: RUN },
    });
    const contract = await reviseDesignContract();
    const prepared = await engine().prepare(
      { contract, activityRole: 'designer' },
      createNullHost('full'),
      { ...context(), activityRecordId: 'answered', hydrateFrom: RUN },
    );
    expect(reviseOf(prepared.gateContext)).toMatchObject({
      baseRecordId: BASE,
      basePayload: world.base,
    });
  });
  it('a correction panel member uses its complete member contract without a consolidated merge base', async () => {
    const own = world.store.activityRecords.get(RUN);
    if (own === undefined) throw new Error('Missing run');
    const memberStep = 'default-cr-2--solution_architect~m1/cycle-2';
    world.store.activityRecords.set(RUN, {
      ...own,
      inputData: { ...own.inputData, stepKey: memberStep, panel: { role: 'member', key: 'm1' } },
    });
    const contract = getStructuredContract('solution_design@1');
    const prepared = await engine().prepare(
      { contract, activityRole: 'designer' },
      createNullHost('full'),
      { ...context(), stepKey: memberStep, panel: { role: 'member', key: 'm1' } },
    );
    expect(reviseOf(prepared.gateContext)).toBeUndefined();
  });
  it('a real plan reviewer stamps the exact upstream design record it reviewed even without execute input', async () => {
    const accepted = world.store.activityRecords.get(BASE);
    const own = world.store.activityRecords.get(RUN);
    if (accepted === undefined || own === undefined)
      throw new Error('Missing exact review fixture');
    const obligation = {
      id: 'policy.design#1',
      documentId: 'policy.design',
      n: 1,
      text: 'Name the entry point.',
      level: 'must' as const,
      evidence: 'cite_file' as const,
      digest: obligationDigest('policy.design#1', 'must', 'Name the entry point.'),
    };
    const ledger = { digest: ledgerDigestOf([obligation]), obligations: [obligation] };
    // The list under the record's `obligations` part (doer-reviewer 2.6).
    const output = {
      ...accepted.outputData,
      obligations: { ledger },
      documentConformance: [
        {
          documentId: 'policy.design',
          status: 'holds',
          locator: 'design#goals',
          items: [{ n: 1, status: 'holds', locator: 'design#goals' }],
        },
      ],
    };
    world.store.activityRecords.set(BASE, { ...accepted, outputData: output });
    const reference = { ...correction().base, ledgerDigest: ledger.digest };
    const reviewStep = 'default-cr-7--plan_review_l2/cycle-1';
    world.store.activityRecords.set('plan-review', {
      ...own,
      id: 'plan-review',
      activityType: 'plan_review_l2',
      inputData: { stepKey: reviewStep, reviewedDeliveries: [reference] },
    });
    const outcome = await engine().runActivity(
      { contract: planReviewContract, activityRole: 'reviewer' },
      createNullHost('dispute'),
      runContext(world, {
        activityRecordId: 'plan-review',
        activityType: 'plan_review_l2',
        stepKey: reviewStep,
        stepParameters: { cycle: 1, assuranceLevel: 2 },
        priorOutputs: {
          ...world.priorOutputs,
          solution_architect: { payload: { wrong: 'latest output' } },
          release_planner: {
            payload: { phases: [{ id: 'P1', steps: [] }] },
            uncoveredRequirementIds: [],
          },
        },
      }),
    );
    expect(outcome.delivered ? 'ok' : outcome.message).toBe('ok');
    expect(world.store.activityRecords.get('plan-review')?.outputData?.['failedList']).toEqual([
      expect.objectContaining({
        producer: 'solution_architect',
        deliveryRecordId: BASE,
        ledgerDigest: ledger.digest,
      }),
    ]);
  });
  it('a consolidator alone retains the exact prior consolidated merge base', async () => {
    const contract = await reviseDesignContract();
    const prepared = await engine().prepare(
      { contract, activityRole: 'designer' },
      createNullHost('full'),
      { ...context(), panel: { role: 'consolidator', members: [] } },
    );
    expect(reviseOf(prepared.gateContext)?.baseRecordId).toBe(BASE);
  });
});

// A run that picks up another record's draft (`hydrateFrom`) never carries its budget
// continuation over inline: progress handed across records needs an authorized checkpoint. The
// record's continuation is read through the delivery reader's `run` part (plan-review-on-the-
// shared-doer-reviewer-base 2.6): a draft's or a legacy record's top-level key, and a level
// record's `run.budgetContinuation`, alike.
//
// The engine's preparation of a run that picks up `RUN`'s record, holding `outputData`.
async function prepareFrom(outputData: Record<string, unknown>) {
  const own = world.store.activityRecords.get(RUN);
  if (own === undefined) throw new Error('Missing fixture');
  world.store.activityRecords.set(RUN, { ...own, outputData });
  world.store.activityRecords.set('answered', {
    ...own,
    id: 'answered',
    outputData: null,
    inputData: { ...own.inputData, answerTo: RUN },
  });
  const contract = await reviseDesignContract();
  return engine().prepare({ contract, activityRole: 'designer' }, createNullHost('full'), {
    ...context(),
    activityRecordId: 'answered',
    hydrateFrom: RUN,
  });
}

describe('a hydrated record’s budget continuation', () => {
  const continuation = { phase: 'active', ordinal: 1 };
  it.each([
    ['a draft’s top-level key', { submitted: {}, budgetContinuation: continuation }],
    [
      'a level record’s run part',
      {
        shape: 'structured',
        summary: '',
        contractId: 'solution_design@1',
        identity: { side: 'doer' },
        payload: {},
        delivered: { documents: [] },
        run: { budgetContinuation: continuation },
      },
    ],
  ])('is refused inline, as %s', async (_where, outputData) => {
    await expect(prepareFrom(outputData)).rejects.toThrow(
      'Continuation progress handoff requires an authorized checkpoint',
    );
  });

  it('is not asked for where the record carries none', async () => {
    await expect(prepareFrom({ submitted: {}, toolCalls: [] })).resolves.toBeDefined();
  });
});
