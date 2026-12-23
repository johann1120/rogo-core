import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { AgentConfig } from '../../src/agent-execution/core/domain/agent.js';
import type { ActivityRecordRow } from '../../src/change-requests/core/domain/activity-record.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import {
  buildDefaultDefinition,
  buildDefinitionFrom,
} from '../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { CR_STEPS, PHASE_STEPS } from '../../src/change-requests/core/pipeline/step-tables.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getContextGatherer } from '../../src/change-requests/core/ports/ContextGatherer.port.js';
import { runFactsOf } from '../../src/change-requests/core/review-protocol/engine-ports.js';
import { ContextGatherer } from '../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { definitionsBeforeTestDetermination } from '../_helpers/before-test-determination.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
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

function doer(contractId: string, levelId: string, summary: string) {
  return {
    shape: 'structured',
    summary,
    contractId,
    identity: { side: 'doer', levelId },
    payload: { summary: [summary] },
    delivered: { documents: [] },
  };
}

function decision(title: string) {
  return {
    shape: 'structured',
    summary: title,
    contractId: 'test_determination@1',
    payload: {
      summary: [title],
      cases: [
        {
          id: 'T1',
          requirementIds: ['R1'],
          action: 'add',
          spec: 'test/unit/schedule.spec.ts',
          title,
          expected: 'The reminder is scheduled.',
          failure: 'A reminder that is never queued would pass.',
        },
      ],
    },
  };
}

const ARCHITECT = { level: 'architect', recordId: 'design' };
const DETAIL = { level: 'detailed_design', recordId: 'detail-revise' };
const SOURCE = { activityType: 'test_determination', recordId: 'decision' };

describe.each(['fake', 'real'] as const)('the test decision handed by id — %s', (adapter) => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
    const like = harness.store.activities.get('planning_triage');
    if (like === undefined) throw new Error('the harness lost planning_triage');
    harness.store.activities.set('test_determination', {
      ...like,
      activityType: 'test_determination',
      displayName: 'Test Determination',
      contextRequirements: [
        { kind: 'prior_output', activity_type: 'solution_architect', required: true },
        { kind: 'prior_output', activity_type: 'detailed_design', required: true },
        { kind: 'prior_output', activity_type: 'test_determination', required: false },
      ] as unknown as Record<string, unknown>,
    });
    for (const type of ['release_planner', 'developer']) {
      const activity = harness.store.activities.get(type);
      if (activity === undefined) throw new Error(`${type} missing`);
      harness.store.activities.set(type, {
        ...activity,
        contextRequirements: [] as unknown as Record<string, unknown>,
      });
    }
  });
  afterEach(() => {
    resetAllPorts();
  });

  async function prepared() {
    const cr = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Hand the decision by id', requirements: '' },
      'tester',
    );
    const definition = {
      cr: buildDefinitionFrom('cr', CR_STEPS),
      phase: buildDefinitionFrom('phase', PHASE_STEPS),
    };
    await getChangeRequestService().recordDefinition(cr.id, {
      ...definition,
      hash: hashDefinitions(definition),
    });
    const base = Gate.roundOne().records[0];
    if (base === undefined) throw new Error('record fixture missing');
    const record = (
      over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id' | 'activityType'>,
    ): ActivityRecordRow => ({
      ...base,
      changeRequestId: cr.id,
      phaseId: null,
      status: 'success',
      inputData: { stepKey: `${over.id}/cycle-1` },
      completedAt: new Date('2026-12-23T10:00:00Z'),
      ...over,
    });
    const later = new Date('2026-12-23T11:00:00Z');
    const rows = [
      record({
        id: 'design',
        activityType: 'solution_architect',
        outputData: doer('solution_design@1', 'architect', 'accepted design'),
      }),
      record({
        id: 'detail-opening',
        activityType: 'detailed_design',
        outputData: doer('detailed_design@1', 'detailed_design', 'the opening'),
        completedAt: new Date('2026-12-23T09:00:00Z'),
      }),
      record({
        id: 'detail-revise',
        activityType: 'detailed_design',
        outputData: doer('detailed_design@1', 'detailed_design', 'the accepted revise'),
      }),
      record({
        id: 'detail-draft',
        activityType: 'detailed_design',
        outputData: doer('detailed_design@1', 'detailed_design', 'a newer draft'),
        completedAt: later,
      }),
      record({
        id: 'decision',
        activityType: 'test_determination',
        outputData: decision('schedules the reminder'),
      }),
      record({
        id: 'decision-draft',
        activityType: 'test_determination',
        outputData: decision('a newer decision nobody accepted'),
        completedAt: later,
      }),
    ];
    for (const row of rows) harness.store.activityRecords.set(row.id, row);
    const run = (
      id: string,
      activityType: string,
      stepKey: string,
      told: Record<string, unknown>,
    ) => {
      const own = record({
        id,
        activityType,
        status: 'running',
        outputData: null,
        completedAt: null,
        inputData: { ...told, stepKey },
      });
      harness.store.activityRecords.set(own.id, own);
      return {
        correlationId: 'test-decision-handover',
        activityType,
        changeRequestId: cr.id,
        activityRecordId: own.id,
        stepKey,
        agentConfig: config,
        ...told,
      };
    };
    return {
      run,
      changeRequestId: cr.id,
      gatherer: adapter === 'real' ? new ContextGatherer() : getContextGatherer(),
    };
  }

  it('the decision reads the accepted designs: the revise over its opening, never a newer draft', async () => {
    const { run, gatherer } = await prepared();
    const context = await gatherer.gather(
      run('decide', 'test_determination', 'default-cr-6--test_determination/cycle-1', {
        upstream: [ARCHITECT, DETAIL],
      }),
    );
    expect(context.upstreamRead?.deliveries.get('detailed_design')?.recordId).toBe('detail-revise');
    expect(context.testSelection).toBe('test_determination');
    expect(context.priorOutputs['detailed_design']).toMatchObject({
      payload: { summary: ['the accepted revise'] },
    });
    expect(context.priorOutputs['solution_architect']).toMatchObject({
      payload: { summary: ['accepted design'] },
    });
  });

  it('a run is told which step selects the tests from its frozen definition, a hosted one too', async () => {
    const { run, gatherer, changeRequestId } = await prepared();
    const params = run('detail', 'detailed_design', 'default-cr-4--detailed_design/cycle-1', {
      upstream: [ARCHITECT],
    });
    expect((await gatherer.gather(params)).testSelection).toBe('test_determination');
    expect((await runFactsOf(changeRequestId, 'detail')).testSelection).toBe('test_determination');

    const legacy = await createCrWithBranch(
      { repositoryId: TEST_IDS.repositoryId, title: 'Frozen before the step', requirements: '' },
      'tester',
    );
    const frozen = definitionsBeforeTestDetermination();
    const before = {
      cr: { ...buildDefaultDefinition('cr'), steps: frozen.cr },
      phase: { ...buildDefaultDefinition('phase'), steps: frozen.phase },
    };
    await getChangeRequestService().recordDefinition(legacy.id, {
      ...before,
      hash: hashDefinitions(before),
    });
    const untold = run(
      'legacy-detail',
      'detailed_design',
      'default-cr-4--detailed_design/cycle-1',
      {},
    );
    const own = harness.store.activityRecords.get('legacy-detail');
    if (own === undefined) throw new Error('record missing');
    harness.store.activityRecords.set('legacy-detail', { ...own, changeRequestId: legacy.id });
    const context = await gatherer.gather({
      ...untold,
      changeRequestId: legacy.id,
      activityRecordId: 'legacy-detail',
    });
    expect(context.testSelection).toBeUndefined();
    expect((await runFactsOf(legacy.id, 'legacy-detail')).testSelection).toBeUndefined();
  });

  it('the planner and the developer read the accepted decision, never a newer one', async () => {
    const { run, gatherer } = await prepared();
    for (const [id, type, stepKey] of [
      ['plan', 'release_planner', 'default-cr-7--release_planner/cycle-1'],
      ['fix', 'developer', 'default-cr-10--developer/cycle-1'],
    ] as const) {
      const context = await gatherer.gather(
        run(id, type, stepKey, { upstream: [ARCHITECT, DETAIL], stepSources: [SOURCE] }),
      );
      expect(context.upstreamRead?.stepSources, type).toEqual(new Set(['test_determination']));
      expect(context.upstreamRead?.deliveries.get('test_determination'), type).toMatchObject({
        recordId: 'decision',
        output: { summary: 'schedules the reminder' },
      });
    }
  });

  it('a decision id of another change request, or none where one is owed, stops the run', async () => {
    const { run, gatherer } = await prepared();
    await expect(
      gatherer.gather(
        run('plan-foreign', 'release_planner', 'default-cr-7--release_planner/cycle-1', {
          upstream: [ARCHITECT, DETAIL],
          stepSources: [{ ...SOURCE, recordId: 'someone-elses' }],
        }),
      ),
    ).rejects.toThrow('missing, foreign, or unsuccessful');
    await expect(
      gatherer.gather(
        run('plan-missing', 'release_planner', 'default-cr-7--release_planner/cycle-1', {
          upstream: [ARCHITECT, DETAIL],
          stepSources: [{ activityType: 'test_determination', recordId: null }],
        }),
      ),
    ).rejects.toThrow('step source has no accepted delivery');
  });

  it('a step skipped at a minimal triage hands no decision and nothing by recency', async () => {
    const { run, gatherer } = await prepared();
    const context = await gatherer.gather(
      run('plan-minimal', 'release_planner', 'default-cr-7--release_planner/cycle-1', {
        upstream: [ARCHITECT],
        stepSources: [{ activityType: 'test_determination', recordId: null, skipped: true }],
      }),
    );
    expect(context.upstreamRead?.stepSources).toEqual(new Set(['test_determination']));
    expect(context.upstreamRead?.deliveries.has('test_determination')).toBe(false);
    expect(context.priorOutputs).not.toHaveProperty('test_determination');
  });
});
