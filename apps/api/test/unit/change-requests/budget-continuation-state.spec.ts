import { describe, expect, it, vi } from 'vitest';
import type { BudgetContinuationSource } from '../../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import type { CrWorkflowInput } from '../../../src/change-requests/core/domain/inputs.js';
import {
  reserveBudgetContinuation,
  validateContinuationSource,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-continuations.js';
import {
  type EvidenceActivities,
  StateRuntime,
} from '../../../src/change-requests/infrastructure/temporal/workflows/state-runtime.js';
import { memoryProgress } from '../../_helpers/memory-progress.js';

function fixture() {
  const definition: CrWorkflowInput['definition'] = {
    id: 'def',
    name: 'test',
    kind: 'cr',
    version: 1,
    scopeLevel: 'global',
    scopeId: null,
    steps: [
      {
        id: 'implement',
        stepIndex: 1,
        nextStepIndex: null,
        kind: 'activity',
        activityType: 'developer',
        config: {},
      },
    ],
  };
  const input: CrWorkflowInput = {
    changeRequestId: 'cr',
    correlationId: 'corr',
    definition,
    phaseDefinition: { ...definition, kind: 'phase', steps: [] },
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
  };
  const evidence = new Map<string, Record<string, unknown>>();
  const projected: number[] = [];
  const progress = memoryProgress();
  const activities: EvidenceActivities = {
    readCrProgressFn: progress.readCrProgressFn,
    applyCrChangesFn: async (write) => {
      const slice = await progress.applyCrChangesFn(write);
      projected.push(slice.progress?.state.counters['cr/implement']?.continuations ?? 0);
      return slice;
    },
    saveCrEvidenceFn: ({ key, payload }) => {
      evidence.set(key, structuredClone(payload));
      return Promise.resolve({ id: key });
    },
    loadCrEvidenceFn: ({ id }) => Promise.resolve(evidence.get(id) ?? {}),
    loadStepOutputsFn: () => Promise.resolve([]),
    loadCrInputFn: () => Promise.resolve({ data: {}, disposition: 'pending', receipt: null }),
    markCrInputAppliedFn: () => Promise.resolve(),
  };
  const runtime = new StateRuntime(input, activities);
  const owner = {
    workflowId: 'wf',
    changeRequestId: 'cr',
    generation: 0,
    executionEpoch: 0,
    stepKey: 'cr/implement' as const,
    cycle: 1,
    activityType: 'developer',
    activityRecordId: 'record',
    seat: { kind: 'single' as const, key: 'main' },
  };
  runtime.change((state) => {
    state.position = {
      ...state.position,
      crStepKey: 'cr/implement',
      crStepIndex: 1,
      activityType: 'developer',
      cycle: 1,
    };
    const step = state.steps['cr/implement'];
    if (step === undefined) throw new Error('missing step');
    step.status = 'running';
    step.cycle = 1;
    step.activeExecutions = { record: { owner, eligible: true } };
  });
  const source: BudgetContinuationSource = {
    sourceId: 'record:submission:1',
    owner,
    contractId: 'developer@1',
    draftRevision: 1,
    segment: 1,
    originalDeadlineAt: Date.now() + 60_000,
    partialRef: { kind: 'record_bundle', id: 'partial' },
  };
  const headerActivity = vi.fn(({ source }: { source: BudgetContinuationSource }) => {
    const header = {
      sourceId: source.sourceId,
      owner: source.owner,
      contractId: source.contractId,
      draftRevision: source.draftRevision,
      segment: source.segment,
      originalDeadlineAt: source.originalDeadlineAt,
    };
    return Promise.resolve({ header, digest: 'a'.repeat(64) });
  });
  return {
    runtime,
    source,
    evidence,
    projected,
    activity: { loadContinuationSourceHeaderFn: headerActivity },
  };
}
function next(source: BudgetContinuationSource, revision: number): BudgetContinuationSource {
  return {
    ...source,
    sourceId: `record:submission:${revision}`,
    draftRevision: revision,
    segment: revision,
    partialRef: { kind: 'record_bundle', id: `partial-${revision}` },
  };
}

describe('canonical budget continuation reservation', () => {
  it('serializes duplicate deliveries and acknowledges only projected counter/ref', async () => {
    const f = fixture();
    const [a, b] = await Promise.all([
      reserveBudgetContinuation(f.runtime, f.activity, f.source),
      reserveBudgetContinuation(f.runtime, f.activity, f.source),
    ]);
    expect(a).toMatchObject({ accepted: true, ordinal: 1, reservationId: 'record:continuation:1' });
    expect(b).toMatchObject({ accepted: true, ordinal: 1, reservationId: 'record:continuation:1' });
    expect(f.runtime.state.counters['cr/implement']?.continuations).toBe(1);
    expect(f.projected.at(-1)).toBe(1);
    expect(f.runtime.state.steps['cr/implement']?.continuationRef).toBeDefined();
  });
  it('enforces frozen default two additional drives, independent of new source', async () => {
    const f = fixture();
    await reserveBudgetContinuation(f.runtime, f.activity, f.source);
    await reserveBudgetContinuation(f.runtime, f.activity, next(f.source, 2));
    expect(await reserveBudgetContinuation(f.runtime, f.activity, next(f.source, 3))).toMatchObject(
      { accepted: false, reason: 'limit' },
    );
    expect(f.runtime.state.counters['cr/implement']?.continuations).toBe(2);
  });
  it('refuses stale physical records and prior epochs even for an existing receipt', async () => {
    const f = fixture();
    await reserveBudgetContinuation(f.runtime, f.activity, f.source);
    expect(
      await reserveBudgetContinuation(f.runtime, f.activity, {
        ...f.source,
        owner: { ...f.source.owner, executionEpoch: 1 },
      }),
    ).toMatchObject({ accepted: false, reason: 'stale_epoch' });
    expect(
      await reserveBudgetContinuation(f.runtime, f.activity, {
        ...f.source,
        sourceId: 'old:submission:1',
        owner: { ...f.source.owner, activityRecordId: 'old' },
      }),
    ).toMatchObject({ accepted: false, reason: 'stale_record' });
  });
  it('rechecks ownership after source activity before spending', async () => {
    const f = fixture();
    f.activity.loadContinuationSourceHeaderFn.mockImplementationOnce(({ source }) => {
      f.runtime.change((state) => {
        const step = state.steps['cr/implement'];
        if (step !== undefined) delete step.activeExecutions;
      });
      const header = {
        sourceId: source.sourceId,
        owner: source.owner,
        contractId: source.contractId,
        draftRevision: source.draftRevision,
        segment: source.segment,
        originalDeadlineAt: source.originalDeadlineAt,
      };
      return Promise.resolve({ header, digest: 'a'.repeat(64) });
    });
    expect(await reserveBudgetContinuation(f.runtime, f.activity, f.source)).toMatchObject({
      accepted: false,
      reason: 'stale_record',
    });
    expect(f.runtime.state.counters['cr/implement']).toBeUndefined();
  });
  it('rejects changed immutable evidence and deadline extension', async () => {
    const f = fixture();
    await reserveBudgetContinuation(f.runtime, f.activity, f.source);
    expect(
      await reserveBudgetContinuation(f.runtime, f.activity, {
        ...f.source,
        partialRef: { kind: 'record_bundle', id: 'changed' },
      }),
    ).toMatchObject({ accepted: false, reason: 'source_conflict' });
    expect(
      await reserveBudgetContinuation(f.runtime, f.activity, {
        ...next(f.source, 2),
        originalDeadlineAt: f.source.originalDeadlineAt + 1,
      }),
    ).toMatchObject({ accepted: false, reason: 'source_conflict' });
  });
  it('does not spend expired, ineligible, or malformed sources', async () => {
    const f = fixture();
    expect(
      await reserveBudgetContinuation(f.runtime, f.activity, {
        ...f.source,
        originalDeadlineAt: 0,
      }),
    ).toMatchObject({ accepted: false, reason: 'deadline' });
    expect(() => {
      validateContinuationSource({ ...f.source, payload: 'not allowed' });
    }).toThrow();
    expect(() => {
      validateContinuationSource({ ...f.source, draftRevision: 2 });
    }).toThrow();
    expect(
      await reserveBudgetContinuation(f.runtime, f.activity, {
        ...f.source,
        contractId: 'designer@1',
      }),
    ).toMatchObject({ accepted: false, reason: 'unavailable' });
    expect(f.activity.loadContinuationSourceHeaderFn).not.toHaveBeenCalled();
  });
  it('a reservation the header load failed on is refused unavailable, never thrown (2.6)', async () => {
    const f = fixture();
    f.activity.loadContinuationSourceHeaderFn.mockRejectedValueOnce(
      new Error('evidence store down'),
    );
    expect(await reserveBudgetContinuation(f.runtime, f.activity, f.source)).toEqual({
      accepted: false,
      sourceId: f.source.sourceId,
      reason: 'unavailable',
    });
    // The catch logs it first (workflow-log.ts): outside a workflow that line is a no-op, so the
    // refusal is all a unit spec sees. The log itself is a `wf.log` sink call.
  });
});
