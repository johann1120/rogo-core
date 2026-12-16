import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { ContextGatherer } from '../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { completionHandoffFor } from '../_helpers/completion-handoff.js';
import { Gate } from '../_helpers/review-gate.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const config: AgentConfig = {
  id: 'agent-stub',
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

function deliveryOutput(summary: string) {
  return {
    shape: 'structured',
    contractId: 'developer@1',
    identity: { side: 'doer', levelId: 'developer' },
    payload: { summary: [summary], deferredSpecs: [] },
    delivered: { documents: [] },
  };
}

describe.each(['fake', 'real'] as const)('completion input gatherer contract — %s', (adapter) => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function prepared() {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Keep the exact delivery', requirements: '' },
      'tester',
    );
    const definition = { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
    await getChangeRequestService().recordDefinition(cr.id, {
      ...definition,
      hash: hashDefinitions(definition),
    });
    const activity = harness.store.activities.get('local_verification');
    if (activity === undefined) throw new Error('local verification missing');
    harness.store.activities.set('local_verification', {
      ...activity,
      contextRequirements: [] as unknown as Record<string, unknown>,
    });
    const base = Gate.roundOne().records[0];
    if (base === undefined) throw new Error('record fixture missing');
    const record = (
      over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id' | 'activityType'>,
    ): ActivityRecordRow => ({ ...base, changeRequestId: cr.id, ...over });
    const accepted = record({
      id: 'accepted',
      activityType: 'developer',
      phaseId: 'phase-1',
      outputData: deliveryOutput('accepted'),
      status: 'success',
      completedAt: new Date('2026-11-13T10:00:00Z'),
    });
    const newer = record({
      ...accepted,
      id: 'newer',
      outputData: deliveryOutput('newer, not accepted'),
      completedAt: new Date('2026-11-13T11:00:00Z'),
    });
    const ref = { level: 'developer', recordId: accepted.id };
    const facts = {
      upstream: [ref],
      aggregateLevel: 'developer',
      phaseDeliveries: { level: 'developer', references: [ref] },
      completionInput: { level: 'developer', aggregate: true, consumers: ['local_verification'] },
      completionPolicy: { revision: 'completion-v1', sources: ['verification' as const] },
      completionGeneration: 0,
    };
    const own = record({
      id: 'verification',
      activityType: 'local_verification',
      phaseId: null,
      status: 'running',
      outputData: null,
      inputData: { ...facts, stepKey: 'default-cr-9--local_verification/cycle-1' },
    });
    for (const row of [accepted, newer, own]) harness.store.activityRecords.set(row.id, row);
    const params = {
      correlationId: 'completion-contract',
      activityType: 'local_verification',
      changeRequestId: cr.id,
      activityRecordId: own.id,
      stepKey: 'default-cr-9--local_verification/cycle-1',
      agentConfig: config,
      ...facts,
    };
    return {
      params,
      facts,
      own,
      gatherer: adapter === 'real' ? new ContextGatherer() : getContextGatherer(),
    };
  }

  it('reads exactly the dispatched records and provenance, ignoring newer successful records', async () => {
    const { params, gatherer } = await prepared();
    const context = await gatherer.gather(params);
    expect(context.upstreamRead?.aggregate?.phases.map((phase) => phase.recordId)).toEqual([
      'accepted',
    ]);
    expect(context.upstreamRead?.acceptedPhases?.phases.map((phase) => phase.recordId)).toEqual([
      'accepted',
    ]);
    expect(context.generation).toBe(0);
    expect(context.completionPolicy?.revision).toBe('completion-v1');
    expect(context.completionInput).toEqual(params.completionInput);
  });

  it('shows exact producer retained conditions in prompts and ignores newer successful evidence', async () => {
    const { params, gatherer } = await prepared();
    const accepted = harness.store.activityRecords.get('accepted');
    const newer = harness.store.activityRecords.get('newer');
    if (accepted === undefined || newer === undefined) throw new Error('producer fixtures missing');
    const handoff = completionHandoffFor('accepted', {});
    accepted.outputData = {
      ...deliveryOutput('accepted'),
      completion: {
        assessments: [handoff.assessment],
        current: handoff.assessment.inputDigest,
        handoff,
      },
    };
    newer.outputData = {
      ...deliveryOutput('newer'),
      completion: {
        assessments: [
          {
            ...handoff.assessment,
            inputDigest: 'newer-different-receipt',
            eligible: true,
            unresolved: [],
          },
        ],
        current: 'newer-different-receipt',
      },
    };
    const context = await gatherer.gather(params);
    expect(context.savedCompletion).toHaveLength(1);
    expect(context.savedCompletion?.[0]).toMatchObject({
      label: 'Producer record accepted',
      view: { current: { eligible: false, targetAttempt: 'accepted' }, handoff },
    });
    expect(
      context.savedCompletion?.flatMap((entry) =>
        entry.view.assessments.map((assessment) => assessment.inputDigest),
      ),
    ).toEqual([handoff.assessment.inputDigest]);
  });

  it('refuses changed or unavailable persisted references instead of switching deliveries', async () => {
    const { params, gatherer, own } = await prepared();
    await expect(
      gatherer.gather({
        ...params,
        phaseDeliveries: {
          level: 'developer',
          references: [{ level: 'developer', recordId: 'newer' }],
        },
      }),
    ).rejects.toThrow('contradict');
    harness.store.activityRecords.set(own.id, {
      ...own,
      inputData: { ...own.inputData, aggregateLevel: 12 },
    });
    await expect(gatherer.gather(params)).rejects.toThrow('malformed');
  });

  it('preserves absent capability on the named legacy path', async () => {
    const { params, gatherer, own } = await prepared();
    harness.store.activityRecords.set(own.id, { ...own, inputData: { stepKey: params.stepKey } });
    const context = await gatherer.gather({
      correlationId: params.correlationId,
      activityType: params.activityType,
      changeRequestId: params.changeRequestId,
      activityRecordId: params.activityRecordId,
      stepKey: params.stepKey,
      agentConfig: config,
    });
    expect(context.upstreamRead).toBeUndefined();
    expect(context.completionInput).toBeUndefined();
    expect(context.generation).toBeUndefined();
  });
});
