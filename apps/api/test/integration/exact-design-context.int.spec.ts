import { obligationLedgerSchema } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import type { GatherContextParams } from '../../src/change-requests/core/domain/inputs.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPriorOutputReader } from '../../src/change-requests/core/ports/PriorOutputReader.port.js';
import type { CorrectionDelivery } from '../../src/change-requests/core/review-protocol/design-correction.js';
import { runFactsOf } from '../../src/change-requests/core/review-protocol/engine-ports.js';
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import { protocolContractLookup } from '../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { ContextGatherer } from '../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { obligationDigest } from '../../src/governance/core/obligation-ledger/extract.js';
import { ledgerDigestOf } from '../../src/governance/core/obligation-ledger/ledger.js';
import { payloadDigest } from '../../src/shared/core/domain/content-digest.js';
import type { FakePriorOutputReader } from '../../src/shared/core/ports/__fakes__/FakePriorOutputReader.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { gateDefinitionFixture } from '../_helpers/gate-definition-fixture.js';
import { Gate } from '../_helpers/review-gate.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const config: AgentConfig = {
  id: 'stub',
  name: 'stub',
  type: 'null',
  mode: null,
  harness: 'none',
  effort: null,
  model: null,
  modelEntryId: null,
  fallbackEntryIds: [],
  maxTurns: null,
  maxBudgetUsd: null,
  taskBudgetTokens: null,
  permissionMode: null,
  authMode: null,
  contextWindow: null,
  parameters: {},
};
let harness: TestHarness;
beforeEach(() => {
  harness = buildTestApp();
});
afterEach(() => {
  resetAllPorts();
});
async function fixture(): Promise<{
  params: GatherContextParams;
  reference: CorrectionDelivery;
  failedList: FailedEntry[];
}> {
  const cr = await createCrWithBranch(
    {
      repositoryId: TEST_IDS.repositoryId,
      title: 'Exact design correction',
      requirements: 'Preserve this design.',
    },
    'tester',
  );
  const definition = await gateDefinitionFixture();
  await getChangeRequestService().recordDefinition(cr.id, {
    ...definition,
    hash: hashDefinitions(definition),
  });
  const architect = harness.store.activities.get('solution_architect');
  if (architect === undefined) throw new Error('Missing architect fixture');
  harness.store.activities.set('solution_architect', {
    ...architect,
    structuredContract: 'solution_design@1',
    contextRequirements: [] as unknown as Record<string, unknown>,
  });
  const original = Gate.roundOne().records.find(
    (record) => record.activityType === 'solution_architect',
  );
  if (original === undefined) throw new Error('Missing accepted record');
  if (original.outputData === null) throw new Error('Missing accepted output');
  const stamped = obligationLedgerSchema.parse(original.outputData['obligationLedger']);
  const obligations = stamped.obligations.map((item) => ({
    ...item,
    digest: obligationDigest(item.id, item.level, item.text, item.answeredInWork),
  }));
  const ledger = { digest: ledgerDigestOf(obligations), obligations };
  const outputData: Record<string, unknown> = {
    ...original.outputData,
    shape: 'structured',
    obligationLedger: ledger,
  };
  const accepted = {
    ...original,
    changeRequestId: cr.id,
    outputData,
    inputData: {
      ...original.inputData,
      panel: { role: 'consolidator', memberRecordIds: ['member-1', 'member-2'] },
    },
  };
  harness.store.activityRecords.set(accepted.id, accepted);
  const payload = protocolContractLookup('solution_design@1')?.readPayload(outputData['payload']);
  if (payload == null) throw new Error('Invalid accepted payload fixture');
  const reference = {
    stepKey: 'cr/default-cr-2',
    activityType: 'solution_architect',
    recordId: accepted.id,
    payloadDigest: payloadDigest(payload),
    ledgerDigest: ledger.digest,
  };
  const failedList: FailedEntry[] = [
    {
      source: 'reviewer',
      reviewer: 'plan_review_l2',
      producer: 'solution_architect',
      obligationId: 'check.side-effects#2',
      ledgerDigest: ledger.digest,
      deliveryRecordId: accepted.id,
      reason: 'The plan exposed a design defect.',
      toHold: 'Name the idempotency key.',
      anchor: 'risks#risk-register',
      findingId: 'f1',
    },
  ];
  const designCorrection = { operationKey: 'retained-op', base: reference };
  const params = {
    correlationId: 'corr-exact',
    activityType: 'solution_architect',
    changeRequestId: cr.id,
    activityRecordId: 'reopened',
    stepKey: 'default-cr-2--solution_architect/cycle-2',
    agentConfig: config,
    designCorrection,
    failedList,
  };
  harness.store.activityRecords.set('reopened', {
    ...original,
    id: 'reopened',
    changeRequestId: cr.id,
    status: 'running',
    completedAt: null,
    outputData: null,
    inputData: { stepKey: params.stepKey, designCorrection, failedList },
  });
  return { params, reference, failedList };
}

describe('explicit standalone design correction context', () => {
  it('gives the reopened opening the exact accepted consolidator base outside a cycling gate', async () => {
    const { params, reference } = await fixture();
    const context = await new ContextGatherer().gather(params);
    expect(context.designCorrection).toEqual(params.designCorrection);
    expect(context.reviseBrief).toContain(reference.recordId);
    expect(context.reviseBrief).toContain(reference.payloadDigest);
    expect(context.failedList).toEqual(params.failedList);
    expect(await runFactsOf(params.changeRequestId, params.activityRecordId)).toMatchObject({
      revise: true,
      designCorrection: params.designCorrection,
    });
  });
  it('required unavailable bases throw instead of silently omitting the revise brief', async () => {
    const { params, reference } = await fixture();
    harness.store.activityRecords.delete(reference.recordId);
    await expect(new ContextGatherer().gather(params)).rejects.toThrow(/exact accepted delivery/);
  });
  it('members receive target findings as context with the normal member contract, while the consolidator keeps scoped revision', async () => {
    const { params, reference } = await fixture();
    const member = {
      ...params,
      stepKey: 'default-cr-2--solution_architect~m1/cycle-2',
      panel: { role: 'member' as const, key: 'm1', agentId: 'member' },
    };
    const own = harness.store.activityRecords.get(params.activityRecordId);
    if (own === undefined) throw new Error('Missing reopened record');
    harness.store.activityRecords.set(own.id, {
      ...own,
      inputData: {
        ...own.inputData,
        stepKey: member.stepKey,
        panel: { role: 'member', key: 'm1' },
      },
    });
    const context = await new ContextGatherer().gather(member);
    expect(context.failedList).toBeUndefined();
    expect(context.reviseBrief).toContain(reference.recordId);
    expect(context.reviseBrief).toContain('normal member contract');
    expect(context.reviseBrief).not.toContain('Submit the revise as');
    expect(await runFactsOf(params.changeRequestId, params.activityRecordId)).toMatchObject({
      revise: false,
      designCorrection: params.designCorrection,
    });
  });
  it('reviewer context replaces misleading latest output with the exact accepted producer it was told to review', async () => {
    const { params, reference } = await fixture();
    const reviewer = harness.store.activities.get('plan_review_l2');
    if (reviewer === undefined) throw new Error('Missing plan reviewer');
    harness.store.activities.set('plan_review_l2', {
      ...reviewer,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'solution_architect', required: true },
      ] as unknown as Record<string, unknown>,
    });
    (getPriorOutputReader() as FakePriorOutputReader).set(
      params.changeRequestId,
      'solution_architect',
      { shape: 'structured', payload: { fabricated: 'latest wrong output' } },
    );
    const source = harness.store.activityRecords.get(params.activityRecordId);
    if (source === undefined) throw new Error('Missing current fixture');
    const reviewStep = 'default-cr-7--plan_review_l2/cycle-1';
    harness.store.activityRecords.set('review', {
      ...source,
      id: 'review',
      activityType: 'plan_review_l2',
      inputData: { stepKey: reviewStep, reviewedDeliveries: [reference] },
    });
    const latest = vi
      .spyOn(getPriorOutputReader(), 'latestOutput')
      .mockRejectedValue(new Error('recency lookup must not run'));
    const reviewParams = { ...params };
    delete reviewParams.designCorrection;
    delete reviewParams.failedList;
    const context = await new ContextGatherer().gather({
      ...reviewParams,
      activityType: 'plan_review_l2',
      activityRecordId: 'review',
      stepKey: reviewStep,
      reviewedDeliveries: [reference],
    });
    expect(context.priorOutputs['solution_architect']?.['payload']).not.toEqual({
      fabricated: 'latest wrong output',
    });
    expect(context.reviewedDeliveries).toEqual([reference]);
    expect(latest).not.toHaveBeenCalled();
    const missingRefs = [{ ...reference, recordId: 'missing' }];
    const oldAuthor = harness.store.activityRecords.get(params.activityRecordId);
    if (oldAuthor === undefined) throw new Error('Missing author fixture');
    harness.store.activityRecords.set(oldAuthor.id, {
      ...oldAuthor,
      inputData: { ...oldAuthor.inputData, reviewedDeliveries: missingRefs },
    });
    await expect(
      new ContextGatherer().gather({
        ...params,
        reviewedDeliveries: missingRefs,
      }),
    ).rejects.toThrow(/exact accepted delivery/);
  });
  // Phase 3 (3.2): the patched path — the run told its upstream by id reads exactly those records,
  // never by recency; a level its upstream does not name is absent; the ids reach its context.
  it('a reviewer told its upstream by id reads the accepted record, and nothing the upstream does not name', async () => {
    const { params, reference } = await fixture();
    const reviewer = harness.store.activities.get('plan_review_l2');
    if (reviewer === undefined) throw new Error('Missing plan reviewer');
    harness.store.activities.set('plan_review_l2', {
      ...reviewer,
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'solution_architect', required: true },
        { kind: 'prior_output', activity_type: 'detailed_design', required: false },
      ] as unknown as Record<string, unknown>,
    });
    const reader = getPriorOutputReader() as FakePriorOutputReader;
    reader.set(params.changeRequestId, 'solution_architect', {
      shape: 'structured',
      payload: { fabricated: 'latest wrong output' },
    });
    reader.set(params.changeRequestId, 'detailed_design', {
      shape: 'structured',
      payload: { fabricated: 'a detail the upstream does not name' },
    });
    const source = harness.store.activityRecords.get(params.activityRecordId);
    if (source === undefined) throw new Error('Missing current fixture');
    const reviewStep = 'default-cr-7--plan_review_l2/cycle-1';
    const upstream = [{ level: 'architect', recordId: reference.recordId }];
    harness.store.activityRecords.set('review', {
      ...source,
      id: 'review',
      activityType: 'plan_review_l2',
      inputData: { stepKey: reviewStep, upstream },
    });
    const latest = vi
      .spyOn(getPriorOutputReader(), 'latestOutput')
      .mockRejectedValue(new Error('recency lookup must not run'));
    const reviewParams = { ...params };
    delete reviewParams.designCorrection;
    delete reviewParams.failedList;
    const context = await new ContextGatherer().gather({
      ...reviewParams,
      activityType: 'plan_review_l2',
      activityRecordId: 'review',
      stepKey: reviewStep,
      upstream,
    });
    const accepted = harness.store.activityRecords.get(reference.recordId);
    expect(context.priorOutputs['solution_architect']?.['payload']).toEqual(
      accepted?.outputData?.['payload'],
    );
    expect(context.priorOutputs).not.toHaveProperty('detailed_design');
    expect(context.upstream).toEqual(upstream);
    expect(latest).not.toHaveBeenCalled();
    // A run whose persisted ids are not the ones it is handed is refused.
    await expect(
      new ContextGatherer().gather({
        ...reviewParams,
        activityType: 'plan_review_l2',
        activityRecordId: 'review',
        stepKey: reviewStep,
        upstream: [{ level: 'architect', recordId: 'missing' }],
      }),
    ).rejects.toThrow(/current run references contradict their persisted input/);
  });
  it('current-run facts refuse missing or malformed stored required references', async () => {
    const { params } = await fixture();
    const own = harness.store.activityRecords.get(params.activityRecordId);
    if (own === undefined) throw new Error('Missing reopened record');
    harness.store.activityRecords.set(own.id, {
      ...own,
      inputData: { designCorrection: { operationKey: 'op', base: {} } },
    });
    await expect(runFactsOf(params.changeRequestId, own.id)).rejects.toThrow(/malformed/);
    await expect(runFactsOf(params.changeRequestId, 'missing-run')).rejects.toThrow(
      /current run ownership/,
    );
  });
});
