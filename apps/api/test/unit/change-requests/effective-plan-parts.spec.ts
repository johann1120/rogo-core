import type { CrViewPlanAmendment } from '@rogo/api-schemas';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { acceptedPlanOf } from '../../../src/change-requests/core/activities/accepted-plan.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { nullReleasePlanPayload } from '../../../src/change-requests/core/activities/release-plan/null-payload.js';
import { registerBuiltInCrParts } from '../../../src/change-requests/core/deliverables/cr-part-readers.js';
import {
  type PartAllowance,
  readCrPart,
} from '../../../src/change-requests/core/deliverables/cr-parts.js';
import { deliveryContract } from '../../../src/change-requests/core/doer-reviewer/contract.js';
import { writeDoerDelivery } from '../../../src/change-requests/core/doer-reviewer/delivery.js';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import type { UpstreamReads } from '../../../src/change-requests/core/domain/prior-output.js';
import { stepDigest } from '../../../src/change-requests/core/pipeline/owed-steps/owed-steps.js';
import {
  registerCrStore,
  resetCrStore,
} from '../../../src/change-requests/core/ports/CrStore.port.js';
import { runReadsPorts } from '../../../src/change-requests/core/scope/run-reads.js';
import { buildUserMessage } from '../../../src/change-requests/infrastructure/agents/execution/output-parsers.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import {
  createFakeCrDocument,
  FakeCrStore,
} from '../../../src/shared/core/ports/__fakes__/FakeCrStore.js';
import { createInMemoryStore } from '../../../src/shared/core/ports/__fakes__/store.js';
import { developerContext } from '../../_helpers/developer-prompt-context.js';

function record(
  id: string,
  outputData: Record<string, unknown>,
  extra: Partial<ActivityRecordRow> = {},
): ActivityRecordRow {
  return {
    id,
    changeRequestId: 'cr',
    phaseId: null,
    activityType: 'release_planner',
    agentId: null,
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 1,
    inputData: null,
    outputData,
    errorMessage: null,
    correlationId: null,
    startedAt: null,
    completedAt: null,
    createdAt: new Date('2026-11-24T12:00:00Z'),
    updatedAt: new Date('2026-11-24T12:00:00Z'),
    ...extra,
  };
}

function fixture(layout: 'modern' | 'legacy' = 'modern') {
  const base = nullReleasePlanPayload('minimal');
  const phase = base.phases[0];
  const step = phase?.steps[0];
  if (phase === undefined || step === undefined) throw new Error('fixture has no phase/step');
  const payload = {
    ...base,
    phases: [
      {
        ...phase,
        id: 'P1',
        steps: [
          {
            ...step,
            id: 'S1',
            does: ['Original current action.'],
            doneMeans: ['Original current proof.'],
          },
        ],
      },
      {
        ...phase,
        id: 'P2',
        steps: [
          {
            ...step,
            id: 'S1',
            does: ['Original dependency action.'],
            doneMeans: ['Original dependency proof.'],
          },
        ],
      },
    ],
    claims: [
      {
        id: 'k1',
        kind: 'exists' as const,
        statement: 'The entry point exists.',
        subject: { path: 'src/change.ts' },
        locators: [],
        expected: true,
      },
    ],
  };
  const output =
    layout === 'legacy'
      ? { shape: 'structured', contractId: 'release_plan@1', summary: 'Accepted plan', payload }
      : writeDoerDelivery(
          deliveryContract({
            contractId: 'release_plan@1',
            side: 'doer',
            payloadSchema: z.unknown(),
          }),
          { summary: 'Accepted plan', payload },
          { identity: { recordId: 'plan-accepted', levelId: 'planner' } },
        );
  const upstream: UpstreamReads = {
    levelDoers: new Set(['release_planner']),
    deliveries: new Map([['release_planner', { recordId: 'plan-accepted', output }]]),
  };
  const resolved = acceptedPlanOf(upstream);
  const amendments: CrViewPlanAmendment[] = resolved.plan.phases.map((entry) => {
    const first = entry.steps[0];
    if (first === undefined) throw new Error('fixture has no step');
    return {
      id: `amend-${entry.id}`,
      planPhaseId: entry.id,
      stepId: first.id,
      beforeDigest: stepDigest(first),
      before: { does: first.does, doneMeans: first.doneMeans },
      after: { does: [`Amended ${entry.id} action.`], doneMeans: [`Amended ${entry.id} proof.`] },
      reason: 'Person approved the correction.',
      by: 'person',
      at: '2026-11-24T13:00:00Z',
    };
  });
  const reads = { ...upstream, planAmendments: amendments };
  const allowance: PartAllowance = {
    recordIds: new Set(['plan-accepted']),
    deliveries: new Map([['release_planner', 'plan-accepted']]),
    upstream: reads,
  };
  return { output, payload, reads, amendments, allowance };
}

describe('effective accepted plan parts', () => {
  let memory: ReturnType<typeof createInMemoryStore>;
  beforeEach(() => {
    memory = createInMemoryStore();
    registerCrStore(new FakeCrStore(memory));
    registerActivityContracts();
    registerBuiltInCrParts();
  });
  afterEach(resetCrStore);

  it.each([
    'modern',
    'legacy',
  ] as const)('reads amended current and cross-phase steps from a %s delivery without changing original evidence', async (layout) => {
    const f = fixture(layout);
    memory.activityRecords.set('plan-accepted', record('plan-accepted', f.output));
    // A newer successful delivery and a newer mutable amendment context must not replace the run's inputs.
    memory.activityRecords.set(
      'newer-plan',
      record(
        'newer-plan',
        { ...f.output, payload: { ...f.payload, summary: ['Newer unrelated plan.'] } },
        { createdAt: new Date('2026-11-24T14:00:00Z') },
      ),
    );
    createFakeCrDocument(memory, 'cr', { generation: 0, status: 'implementation' });
    const document = memory.crDocuments.get('cr');
    if (document === undefined) throw new Error('fixture document missing');
    document.view.amendments = f.amendments.map((amendment) => ({
      ...amendment,
      after: { does: ['Newer mutable instruction.'] },
    }));
    const originalDigest = payloadDigest(f.output);
    const originalBytes = JSON.stringify(f.output);
    const run = runReadsPorts().runReads({
      changeRequestId: 'cr',
      activityRecordId: 'own',
      activityType: 'developer',
      worktreePath: '/wt',
      phaseId: 'phase-2',
      gateContext: {},
      upstream: { reads: f.reads, recorded: [] },
    });
    const gatePlan = acceptedPlanOf(f.reads).plan;
    const current = gatePlan.phases[0];
    if (current === undefined) throw new Error('fixture current phase missing');
    const userMessage = buildUserMessage(
      developerContext({
        upstreamRead: f.reads,
        phase: {
          phaseId: 'phase-1',
          phaseNumber: 1,
          totalPhases: gatePlan.phases.length,
          description: current.title,
          files: current.files,
          steps: current.steps,
        },
      }),
    );
    for (const action of current.steps.flatMap((step) => step.does))
      expect(userMessage).toContain(action);
    for (const proof of current.steps.flatMap((step) => step.doneMeans))
      expect(userMessage).toContain(`done means: ${proof}`);
    expect(userMessage).not.toContain('Original current action.');
    expect(userMessage).not.toContain('Original current proof.');
    expect(userMessage).not.toContain('Newer mutable instruction.');
    for (const phase of gatePlan.phases) {
      const step = phase.steps[0];
      if (step === undefined) throw new Error('fixture step missing');
      await expect(run.crPart('plan', `${phase.id}.${step.id}`)).resolves.toEqual({
        recordId: 'plan-accepted',
        part: `${phase.id}.${step.id}`,
        value: step,
      });
      expect(step.does).toEqual([`Amended ${phase.id} action.`]);
      expect(step.doneMeans).toEqual([`Amended ${phase.id} proof.`]);
    }
    const original = await run.crPart('delivery', 'plan-accepted');
    expect(original).toMatchObject({ recordId: 'plan-accepted', payload: f.payload });
    expect(JSON.stringify(f.output)).toBe(originalBytes);
    expect(payloadDigest(f.output)).toBe(originalDigest);
  });

  it('preserves phase metadata, summary, claims and part-list vocabulary through the existing adapter', async () => {
    const f = fixture();
    memory.activityRecords.set('plan-accepted', record('plan-accepted', f.output));
    const query = { changeRequestId: 'cr', part: 'plan' as const, allowance: f.allowance };
    await expect(readCrPart(query)).resolves.toEqual({
      recordId: 'plan-accepted',
      parts: ['P1', 'P1.S1', 'P2', 'P2.S1', 'summary', 'claim k1'],
    });
    const { steps, ...phase } = f.payload.phases[0] ?? {};
    expect(steps).toHaveLength(1);
    await expect(readCrPart({ ...query, id: 'P1' })).resolves.toMatchObject({ value: phase });
    await expect(readCrPart({ ...query, id: 'summary' })).resolves.toMatchObject({
      value: f.payload.summary,
    });
    await expect(readCrPart({ ...query, id: 'claim k1' })).resolves.toMatchObject({
      value: f.payload.claims[0],
    });
  });

  it('uses current amendment context for operator reads, while a run without amendments keeps its captured input', async () => {
    const f = fixture();
    memory.activityRecords.set('plan-accepted', record('plan-accepted', f.output));
    createFakeCrDocument(memory, 'cr', { generation: 0, status: 'implementation' });
    const document = memory.crDocuments.get('cr');
    if (document === undefined) throw new Error('fixture document missing');
    document.view.amendments = f.amendments;
    await expect(
      readCrPart({ changeRequestId: 'cr', part: 'plan', id: 'P1.S1' }),
    ).resolves.toMatchObject({ value: { does: ['Amended P1 action.'] } });
    const unamended: UpstreamReads = {
      levelDoers: f.reads.levelDoers,
      deliveries: f.reads.deliveries,
    };
    await expect(
      readCrPart({
        changeRequestId: 'cr',
        part: 'plan',
        id: 'P1.S1',
        allowance: { ...f.allowance, upstream: unamended },
      }),
    ).resolves.toMatchObject({ value: { does: ['Original current action.'] } });
  });

  it('refuses missing, foreign, mismatched and unknown plan parts without choosing a newer delivery', async () => {
    const f = fixture();
    memory.activityRecords.set('newer-plan', record('newer-plan', f.output));
    const query = { changeRequestId: 'cr', part: 'plan' as const, allowance: f.allowance };
    await expect(
      readCrPart({ ...query, allowance: { recordIds: new Set(), deliveries: new Map() } }),
    ).rejects.toThrow('upstream holds no release_planner');
    await expect(readCrPart(query)).rejects.toThrow('No record plan-accepted');
    memory.activityRecords.set(
      'plan-accepted',
      record('plan-accepted', f.output, { changeRequestId: 'foreign' }),
    );
    await expect(readCrPart(query)).rejects.toThrow('No record plan-accepted');
    memory.activityRecords.set('plan-accepted', record('plan-accepted', f.output));
    await expect(readCrPart({ ...query, id: 'P3.S99' })).rejects.toThrow('No part "P3.S99"');
    await expect(
      readCrPart({
        ...query,
        allowance: { ...f.allowance, upstream: { ...f.reads, deliveries: new Map() } },
      }),
    ).rejects.toThrow('handed planner delivery is missing');
  });

  it('admits exactly the already-handed accepted phase records for source retrieval', async () => {
    const f = fixture();
    memory.activityRecords.set(
      'previous-phase',
      record('previous-phase', f.output, { activityType: 'developer', phaseId: 'phase-1' }),
    );
    memory.activityRecords.set(
      'other-phase',
      record('other-phase', f.output, { activityType: 'developer', phaseId: 'phase-3' }),
    );
    const run = runReadsPorts().runReads({
      changeRequestId: 'cr',
      activityRecordId: 'own',
      activityType: 'developer',
      worktreePath: '/wt',
      phaseId: 'phase-2',
      gateContext: {},
      upstream: {
        reads: {
          ...f.reads,
          acceptedPhases: {
            level: 'developer',
            producer: 'developer',
            phases: [{ recordId: 'previous-phase', phaseId: 'phase-1', output: f.output }],
            fix: null,
          },
        },
        recorded: [],
      },
    });
    await expect(run.crPart('delivery', 'previous-phase')).resolves.toMatchObject({
      recordId: 'previous-phase',
    });
    await expect(run.crPart('delivery', 'other-phase')).rejects.toThrow(
      "not one of this run's upstream deliveries",
    );
  });
});
