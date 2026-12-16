import { planFileSchema, readDoerDelivery } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { mapAgentToConfig } from '../../src/agent-execution/core/domain/mapAgentToConfig.js';
import { developerContract } from '../../src/change-requests/core/activities/developer/contract.js';
import { crDocsDirRel } from '../../src/change-requests/core/deliverables/layout.js';
import { hashDefinitions } from '../../src/change-requests/core/domain/definition-snapshot.js';
import { getArtifactPersister } from '../../src/change-requests/core/ports/ArtifactPersister.port.js';
import { getChangeRequestService } from '../../src/change-requests/core/ports/ChangeRequestService.port.js';
import { getPhaseService } from '../../src/change-requests/core/ports/PhaseService.port.js';
import { getPlanFileStore } from '../../src/change-requests/core/ports/PlanFileStore.port.js';
import { getStepCommentService } from '../../src/change-requests/core/ports/StepCommentService.port.js';
import { reviewProtocolPorts } from '../../src/change-requests/core/review-protocol/engine-ports.js';
import type { FailedEntry } from '../../src/change-requests/core/review-protocol/failed-list.js';
import {
  createEngine,
  createFinalizeHost,
} from '../../src/change-requests/core/structured-contract/index.js';
import { ContextGatherer } from '../../src/change-requests/infrastructure/agents/execution/context-gatherer.js';
import { engineContextOf } from '../../src/change-requests/infrastructure/agents/execution/contract-run.js';
import { getAuditEmitter } from '../../src/platform/core/ports/AuditEmitter.port.js';
import { createCrWithBranch } from '../_helpers/change-requests.js';
import { gateDefinitionFixture } from '../_helpers/gate-definition-fixture.js';
import { Gate } from '../_helpers/review-gate.js';
import { specRunTools } from '../_helpers/run-tools.js';
import { buildTestApp, resetAllPorts, TEST_IDS, type TestHarness } from './_setup.js';

const FAILED: FailedEntry = {
  source: 'verifier',
  reviewer: 'local_verification',
  recordId: 'lint-1',
  output: 'Lint failed.',
  files: ['src/lint.ts'],
};

describe('the developer revise scope before its plan reset', () => {
  let harness: TestHarness;
  beforeEach(() => {
    harness = buildTestApp();
  });
  afterEach(resetAllPorts);

  it('the real gatherer and engine use the same exact-base scope, persist it, then reset statuses', async () => {
    const cr = await createCrWithBranch({
      repositoryId: TEST_IDS.repositoryId,
      title: 'Complete blocked payment',
      requirements: '# Payment',
    });
    if (cr.worktreePath === null) throw new Error('fixture requires a worktree');
    const docs = `${cr.worktreePath}/${crDocsDirRel(cr.crNumber, cr.slug)}`;
    const phase = await getPhaseService().create({
      changeRequestId: cr.id,
      phaseNumber: 1,
      phaseName: 'Payment',
    });
    const plan = planFileSchema.parse({
      version: 1,
      cr: 'CR-1',
      summary: 'Payment',
      status: 'in_progress',
      phases: [
        {
          id: 'P-payment',
          title: 'Payment',
          status: 'in_progress',
          satisfies: [],
          files: ['src/lint.ts', 'src/payment.ts'],
          beyondCode: [],
          steps: [
            {
              id: 'S1',
              title: 'Lint',
              does: ['Fix lint.'],
              files: ['src/lint.ts'],
              doneMeans: ['Lint passes.'],
              status: 'done',
            },
            {
              id: 'S2',
              title: 'Payment',
              does: ['Implement payment.'],
              files: ['src/payment.ts'],
              doneMeans: ['Payment works.'],
              status: 'done',
            },
          ],
        },
      ],
    });
    await getPlanFileStore().write(cr.worktreePath, docs, plan, cr.id);
    const definition = await gateDefinitionFixture();
    await getChangeRequestService().recordDefinition(cr.id, {
      ...definition,
      hash: hashDefinitions(definition),
    });
    const developer = harness.store.activities.get('developer');
    const agent = harness.store.agents.get(TEST_IDS.nullAgentId);
    if (developer === undefined || agent === undefined)
      throw new Error('missing developer fixtures');
    harness.store.activities.set('developer', { ...developer, structuredContract: 'developer@1' });
    const original = Gate.roundOne().records[0];
    if (original === undefined) throw new Error('missing record template');
    const base = {
      ...original,
      id: 'developer-base',
      changeRequestId: cr.id,
      phaseId: phase.id,
      activityType: 'developer',
      status: 'success',
      inputData: { stepKey: 'phase-1--default-phase-1--developer/cycle-1' },
      outputData: {
        shape: 'structured',
        contractId: 'developer@1',
        payload: {
          summary: ['Partial work.'],
          fileChanges: [
            {
              filePath: 'src/lint.ts',
              operation: 'modify',
              isTest: false,
              summary: ['Lint work.'],
            },
          ],
          steps: [
            { step: 'S1', status: 'done' },
            { step: 'S2', status: 'blocked', note: 'Still needs the payment handler.' },
          ],
        },
      },
    };
    const runKey = 'phase-1--default-phase-2--developer/cycle-2';
    harness.store.activityRecords.set(base.id, base);
    harness.store.activityRecords.set('developer-run', {
      ...base,
      id: 'developer-run',
      status: 'running',
      inputData: { stepKey: runKey, failedList: [FAILED] },
      outputData: null,
      completedAt: null,
    });
    const context = await new ContextGatherer().gather({
      correlationId: 'corr-plan-revise',
      activityType: 'developer',
      changeRequestId: cr.id,
      phaseId: phase.id,
      activityRecordId: 'developer-run',
      stepKey: runKey,
      agentConfig: mapAgentToConfig(agent),
      failedList: [FAILED],
    });
    expect(context.failedList).toEqual([
      FAILED,
      {
        source: 'plan',
        phaseId: 'P-payment',
        stepId: 'S2',
        deliveryRecordId: base.id,
        reason: 'Still needs the payment handler.',
        files: ['src/payment.ts'],
      },
    ]);
    expect(context.reviseBrief).toContain('plan:P-payment:S2');
    expect(context.reviseBrief).toContain('`step S2`');

    const engine = createEngine({
      ...specRunTools(),
      persister: getArtifactPersister(),
      comments: getStepCommentService(),
      audit: getAuditEmitter(),
      ...reviewProtocolPorts(),
    });
    const input = await engineContextOf(context, agent.id);
    const prepared = await engine.prepare(
      { contract: developerContract, activityRole: 'coder' },
      createFinalizeHost({}),
      input,
    );
    expect(prepared.gateContext.revise?.failedList).toEqual(context.failedList);
    expect(
      (await getPlanFileStore().read(cr.worktreePath, docs, cr.id))?.phases[0]?.steps.map(
        (step) => step.status,
      ),
    ).toEqual(['pending', 'pending']);
    expect(
      // The revise input the run's record keeps, under its `revise` part (doer-reviewer 2.6).
      readDoerDelivery(harness.store.activityRecords.get('developer-run')?.outputData ?? {}).revise
        .failedList,
    ).toEqual(context.failedList);
    expect(harness.store.activityRecords.get('developer-run')?.inputData?.['failedList']).toEqual([
      FAILED,
    ]);
    const retried = await engine.prepare(
      { contract: developerContract, activityRole: 'coder' },
      createFinalizeHost({}),
      input,
    );
    expect(retried.gateContext.revise?.failedList).toEqual(context.failedList);
    const revise = retried.gateContext.revise;
    if (revise === undefined) throw new Error('expected the exact revise base');
    const outcome = await engine.runActivity(
      { contract: developerContract, activityRole: 'coder' },
      createFinalizeHost({
        base: { recordId: revise.baseRecordId, digest: revise.baseDigest },
        edits: [
          {
            op: 'replace',
            part: 'src/lint.ts',
            value: {
              filePath: 'src/lint.ts',
              operation: 'modify',
              isTest: false,
              summary: ['Lint is fixed.'],
            },
          },
          {
            op: 'insert',
            part: 'src/payment.ts',
            value: {
              filePath: 'src/payment.ts',
              operation: 'create',
              isTest: false,
              summary: ['Payment is implemented.'],
            },
          },
        ],
        // Each edit names the failed entry it fixes (verified-review-cycle 5.4).
        fixes: [
          { part: 'src/lint.ts', entries: ['verifier:local_verification:1'], reason: 'lint' },
          { part: 'src/payment.ts', entries: ['plan:P-payment:S2'], reason: 'the blocked step' },
        ],
        steps: [
          { step: 'S1', status: 'done' },
          { step: 'S2', status: 'done' },
        ],
      }),
      input,
    );
    expect(outcome.delivered, JSON.stringify(outcome)).toBe(true);
    if (!outcome.delivered) throw new Error(outcome.message);
    expect(readDoerDelivery(outcome.output).revise.failedList).toEqual(context.failedList);
    expect(outcome.output.payload).not.toHaveProperty('reviseFailedList');
  });
});
