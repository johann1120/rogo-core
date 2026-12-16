import type { CrProgressState } from '@rogo/api-schemas';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hashDefinitions } from '../../../src/change-requests/core/domain/definition-snapshot.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import { loadDesignCorrectionBatch } from '../../../src/change-requests/core/pipeline/design-correction/load.js';
import {
  type DesignCorrectionPreparationPorts,
  type PrepareDesignCorrectionInput,
  prepareDesignCorrection,
} from '../../../src/change-requests/core/pipeline/design-correction/prepare.js';
import type { ProducedDocumentRevision } from '../../../src/change-requests/core/ports/ProducedDocumentRepository.port.js';
import {
  type DesignCorrectionBatch,
  planDesignCorrection,
} from '../../../src/change-requests/core/review-protocol/design-correction.js';
import {
  type FailedEntry,
  failedEntryId,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import { DESIGN_CORRECTION_EVIDENCE_MAX_BYTES } from '../../../src/platform/core/domain/settings/workflow.js';
import { snapshotOf } from '../../_helpers/snapshot-of.js';

let state: CrProgressState;
let batch: DesignCorrectionBatch;
let ports: DesignCorrectionPreparationPorts;
let input: PrepareDesignCorrectionInput;
let order: string[];
let definitions: ReturnType<typeof definition>;
function definition() {
  const cr = buildDefaultDefinition('cr');
  const phase = buildDefaultDefinition('phase');
  return { cr, phase, hash: hashDefinitions({ cr, phase }) };
}
function revision(recordId: string): ProducedDocumentRevision {
  return {
    id: `doc-${recordId}`,
    changeRequestId: 'cr',
    activityRecordId: recordId,
    path: `docs/${recordId}/output.md`,
    content: 'Original exact bytes',
    contentHash: 'hash',
    writeIntentId: null,
    sequence: 1,
    createdAt: new Date(),
  };
}
beforeEach(() => {
  definitions = definition();
  state = createCrState({ crId: 'cr', definitionHash: definitions.hash });
  const planGate = definitions.cr.steps.find(
    (step) => step.kind === 'gate_cycle' && step.config.producerActivityType === 'release_planner',
  );
  const detailed = definitions.cr.steps.find(
    (step) => step.kind === 'activity' && step.activityType === 'detailed_design',
  );
  if (planGate === undefined || detailed === undefined)
    throw new Error('missing frozen fixture steps');
  const originKey = `cr/${planGate.id}`;
  const planned = planDesignCorrection({
    definition: definitions.cr,
    definitionHash: definitions.hash,
    generation: 0,
    gateStepKey: originKey,
    cycle: 2,
    rejected: [
      {
        validator: 'plan_review_l2',
        recordId: 'review',
        outputData: {
          failedList: [
            {
              source: 'reviewer',
              reviewer: 'plan_review_l2',
              producer: 'detailed_design',
              obligationId: 'design#1',
              ledgerDigest: 'ledger',
              deliveryRecordId: 'accepted',
              reason: 'Correct this design claim',
              toHold: null,
              anchor: 'overview',
              findingId: 'F1',
            },
          ],
        },
      },
    ],
    deliveries: [
      {
        stepKey: `cr/${detailed.id}`,
        activityType: 'detailed_design',
        recordId: 'accepted',
        payloadDigest: 'payload',
        ledgerDigest: 'ledger',
      },
    ],
    oldPhaseIds: ['old-phase'],
    assurance: { level: 3, pinned: true, oneWayDoor: true },
    budgets: {},
  });
  if (planned === null) throw new Error('missing correction batch');
  batch = planned;
  for (const step of definitions.cr.steps) {
    Reflect.set(state.steps, `cr/${step.id}`, {
      stepIndex: step.stepIndex,
      kind: step.kind,
      statusOnEntry: 'design',
      activityType: step.kind === 'activity' ? step.activityType : null,
      status: 'success',
      cycle: 1,
      recordIds: [],
    });
  }
  Reflect.set(state.steps, 'phase:old-phase/old-developer', {
    stepIndex: 1,
    kind: 'activity',
    statusOnEntry: 'implementation',
    activityType: 'developer',
    status: 'success',
    cycle: 1,
    recordIds: [],
  });
  state.phases = [
    { id: 'old-phase', number: 1, name: 'Old', description: null, status: 'completed' },
  ];
  state.position = {
    ...state.position,
    crStepKey: originKey,
    crStepIndex: planGate.stepIndex,
    cycle: 2,
  };
  input = {
    changeRequestId: 'cr',
    generation: 0,
    executionEpoch: 0,
    ref: { kind: 'record_bundle', id: 'batch' },
  };
  state.designCorrection = {
    ref: input.ref,
    stage: 'retained',
    generation: 0,
    executionEpoch: 0,
    originGateKey: originKey,
    targetKeys: batch.targets.map((target) => target.stepKey),
  };
  order = [];
  ports = {
    crStates: {
      read: () =>
        Promise.resolve({
          state: snapshotOf(state),
          generation: 0,
          seq: state.seq,
          updatedAt: new Date().toISOString(),
        }),
    },
    crEvidence: { load: () => Promise.resolve({ batch }) },
    frozenSettings: { read: () => Promise.resolve(null) },
    changeRequests: { readDefinition: () => Promise.resolve(definitions) },
    crDocuments: {
      capture: vi.fn(() => {
        order.push('capture');
        return Promise.resolve();
      }),
    },
    producedDocuments: {
      byRecord: vi.fn((_cr: string, recordId: string) => {
        order.push('retained');
        return Promise.resolve([revision(recordId)]);
      }),
    },
    sessionAnchors: {
      clearSteps: vi.fn(
        async (_cr: string, _prefixes: readonly string[], guard?: () => Promise<void>) => {
          await guard?.();
          order.push('anchors');
          return 1;
        },
      ),
    },
    runInterventions: {
      clearSteps: vi.fn(
        async (_cr: string, _prefixes: readonly string[], guard?: () => Promise<void>) => {
          await guard?.();
          order.push('interventions');
        },
      ),
    },
    phases: {
      supersedeExact: vi.fn(() => {
        order.push('phases');
        return Promise.resolve();
      }),
    },
  };
});
function prepared() {
  if (state.designCorrection === undefined) throw new Error('missing operation');
  state.designCorrection.stage = 'prepared';
}
function addTypedReason(level = 'detailed_design'): void {
  const target = batch.targets[0];
  if (target === undefined) throw new Error('missing target');
  const entry: FailedEntry = {
    source: 'verifier',
    reviewer: 'plan_review_l2',
    recordId: 'review',
    output: 'Accepted upstream condition needs correction',
    files: [],
    completion: {
      assessmentDigest: 'assessment',
      action: {
        reasonId: 'requirement.condition_failed',
        conditionId: 'R1@accepted',
        owner: { level, recordId: target.base.recordId, capability: 'design_correction' },
        permittedWork: [],
      },
    },
  };
  const index = batch.originalFailedList.length;
  batch = {
    ...batch,
    originalFailedList: [...batch.originalFailedList, entry],
    entries: [
      ...batch.entries,
      {
        originalIndex: index,
        originalEntryId: failedEntryId(entry, index),
        sourceReviewRecordId: 'review',
      },
    ],
    targets: [{ ...target, entryIndexes: [...target.entryIndexes, index] }],
  };
}

describe('cold correction evidence loading', () => {
  it('loads and prepares typed correction evidence beside its real reviewed target, preserving exact source and cleanup scope', async () => {
    addTypedReason();
    expect(await prepareDesignCorrection(input, ports)).toEqual({ reused: false });
    prepared();
    const loaded = await loadDesignCorrectionBatch(input, ports);
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.batch.targets[0]?.entryIndexes).toEqual([0, 1]);
    expect(loaded.batch.originalFailedList[1]).toHaveProperty(
      'completion.assessmentDigest',
      'assessment',
    );
    expect(order.indexOf('capture')).toBeLessThan(order.indexOf('anchors'));
    expect(ports.phases.supersedeExact).toHaveBeenCalledWith('cr', ['old-phase']);
  });

  it('refuses a typed owner level differing from the exact frozen review gate before any cleanup', async () => {
    addTypedReason('another-level');
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow(
      'frozen producer and reviews',
    );
    expect(order).toEqual([]);
  });
  it('validates a prepared batch at the exact rejected frozen gate', async () => {
    prepared();
    expect(await loadDesignCorrectionBatch(input, ports)).toEqual({ ok: true, batch });
    expect(order).toEqual([]);
  });
  it('validates a reopened incoming subset after the position has rewound', async () => {
    prepared();
    if (state.designCorrection === undefined) throw new Error('missing operation');
    state.designCorrection.stage = 'reopened';
    const target = batch.targets[0];
    if (target === undefined) throw new Error('missing target');
    state.position.crStepKey = target.stepKey;
    state.position.crStepIndex = target.stepIndex;
    const step = Object.getOwnPropertyDescriptor(state.steps, target.stepKey)?.value as
      | CrProgressState['steps'][string]
      | undefined;
    if (step === undefined) throw new Error('missing step');
    step.status = 'running';
    step.incomingCorrection = { ref: input.ref, targetKey: target.stepKey };
    expect(await loadDesignCorrectionBatch({ ...input, targetKey: target.stepKey }, ports)).toEqual(
      {
        ok: true,
        batch,
      },
    );
    state.position.crStepKey = batch.origin.gateStepKey;
    expect(
      await loadDesignCorrectionBatch({ ...input, targetKey: target.stepKey }, ports),
    ).toMatchObject({ ok: false });
    state.position.crStepKey = target.stepKey;
    step.incomingCorrection.ref = { kind: 'record_bundle', id: 'other' };
    expect(
      await loadDesignCorrectionBatch({ ...input, targetKey: target.stepKey }, ports),
    ).toMatchObject({
      ok: false,
    });
  });
  it.each([
    'malformed',
    'definition',
    'targets',
    'bound',
  ] as const)('refuses %s evidence after a cold restore', async (failure) => {
    prepared();
    if (failure === 'malformed')
      ports.crEvidence.load = () => Promise.resolve({ batch: { version: 1 } });
    if (failure === 'definition') ports.changeRequests.readDefinition = () => Promise.resolve(null);
    if (failure === 'targets' && state.designCorrection !== undefined)
      state.designCorrection.targetKeys = [];
    if (failure === 'bound') {
      ports.frozenSettings.read = () =>
        Promise.resolve({ [DESIGN_CORRECTION_EVIDENCE_MAX_BYTES.key]: 65_536 });
      ports.crEvidence.load = () => Promise.resolve({ batch, padding: 'x'.repeat(65_536) });
    }
    expect(await loadDesignCorrectionBatch(input, ports)).toMatchObject({ ok: false });
  });
  it('refuses ownership lost while evidence is loading', async () => {
    prepared();
    ports.crEvidence.load = () => {
      state.executionEpoch += 1;
      return Promise.resolve({ batch });
    };
    expect(await loadDesignCorrectionBatch(input, ports)).toMatchObject({ ok: false });
  });
});
describe('automatic correction preparation barrier', () => {
  it('retains exact old bytes before scoped cleanup, with no operator redo or Git reset', async () => {
    expect(await prepareDesignCorrection(input, ports)).toEqual({ reused: false });
    expect(order).toEqual(['capture', 'retained', 'anchors', 'interventions', 'phases']);
    expect(ports.phases.supersedeExact).toHaveBeenCalledWith('cr', ['old-phase']);
    const clear = vi.mocked(ports.sessionAnchors.clearSteps).mock.calls[0];
    expect(clear?.[1]).toContain('phase-1--old-developer');
    expect(clear?.[1]).not.toContain('default-cr-2');
  });
  it.each([
    'prepared',
    'reopened',
  ] as const)('does no cleanup after the operation is %s', async (stage) => {
    if (state.designCorrection === undefined) throw new Error('missing operation');
    state.designCorrection.stage = stage;
    expect(await prepareDesignCorrection(input, ports)).toEqual({ reused: true });
    expect(order).toEqual([]);
  });
  it('fails before cleanup if capture cannot retain the current documents', async () => {
    vi.mocked(ports.crDocuments.capture).mockRejectedValue(new Error('retention unavailable'));
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow('retention unavailable');
    expect(order).toEqual([]);
  });
  it('requires immutable documents attributed to each exact accepted base', async () => {
    vi.mocked(ports.producedDocuments.byRecord).mockResolvedValue([]);
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow('exact immutable document');
    expect(order).toEqual(['capture']);
  });
  it('refuses a foreign generation before any side effect', async () => {
    state.generation += 1;
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow('no longer owns');
    expect(order).toEqual([]);
  });
  it('rechecks ownership after loading retained evidence', async () => {
    ports.crEvidence.load = () => {
      state.executionEpoch += 1;
      return Promise.resolve({ batch });
    };
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow('no longer owns');
    expect(order).toEqual([]);
  });
  it('refuses a modified frozen suffix or definition', async () => {
    definitions.hash = 'different';
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow('rejected frozen gate');
    expect(order).toEqual([]);
  });
  it('malformed retained evidence fails as a non-retryable domain refusal before side effects', async () => {
    ports.crEvidence.load = () => Promise.resolve({ batch: { version: 1 } });
    await expect(prepareDesignCorrection(input, ports)).rejects.toMatchObject({
      name: 'DesignCorrectionPreparationError',
    });
    expect(order).toEqual([]);
  });
  it('checks the frozen evidence bound before decoding or clearing', async () => {
    ports.frozenSettings.read = () =>
      Promise.resolve({ [DESIGN_CORRECTION_EVIDENCE_MAX_BYTES.key]: 64 * 1024 });
    ports.crEvidence.load = () => Promise.resolve({ batch, extra: 'x'.repeat(70_000) });
    await expect(prepareDesignCorrection(input, ports)).rejects.toThrow('frozen storage bound');
    expect(order).toEqual([]);
  });
  it('a delayed anchor lease checks the preparation stage before clearing a newer anchor', async () => {
    ports.sessionAnchors.clearSteps = async (_cr, _prefixes, guard) => {
      if (state.designCorrection === undefined) throw new Error('missing operation');
      state.designCorrection.stage = 'prepared';
      await guard?.();
      order.push('wrong late anchor clear');
      return 1;
    };
    expect(await prepareDesignCorrection(input, ports)).toEqual({ reused: true });
    expect(order).toEqual(['capture', 'retained']);
  });
  it('retries only while retained and never names newly synthesized phase IDs', async () => {
    await prepareDesignCorrection(input, ports);
    state.phases.push({
      id: 'new-phase',
      number: 2,
      name: 'New',
      description: null,
      status: 'pending',
    });
    await prepareDesignCorrection(input, ports);
    expect(vi.mocked(ports.phases.supersedeExact).mock.calls).toEqual([
      ['cr', ['old-phase']],
      ['cr', ['old-phase']],
    ]);
  });
});
