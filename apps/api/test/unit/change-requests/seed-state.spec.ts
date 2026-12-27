import type { CrProgressState } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';
import type { BudgetContinuationOwner } from '../../../src/agent-execution/core/ports/BudgetContinuations.port.js';
import type { CrControlInputRow } from '../../../src/change-requests/core/ports/CrControlInputs.port.js';
import type { Version1DesignCorrectionBatch } from '../../../src/change-requests/core/review-protocol/design-correction.js';
import { failedEntryId } from '../../../src/change-requests/core/review-protocol/failed-list.js';
import type { SeedRecord } from '../../../src/change-requests/core/seeds/manifest.js';
import {
  remapSeedBundle,
  remapSeedInput,
  remapSeedState,
  seedCaptureClosure,
  seedEvidenceOf,
  seedSnapshotAtBoundary,
  stateAtBoundary,
} from '../../../src/change-requests/core/seeds/state.js';
import { createCrState } from '../../../src/change-requests/core/state/create.js';
import {
  decodeBudgetContinuationCheckpoint,
  digestOf,
} from '../../../src/change-requests/core/structured-contract/budget-continuation-evidence.js';

function checkpoint(): CrProgressState {
  const state = createCrState({ crId: 'old-cr', definitionHash: 'frozen-definition' });
  state.seq = 40;
  state.steps = {
    'cr/design': {
      stepIndex: 0,
      kind: 'activity',
      activityType: 'solution_architect',
      statusOnEntry: 'design',
      status: 'success',
      cycle: 2,
      resultRef: { kind: 'record_bundle', id: 'result-2' },
      assuranceLevel: 3,
    },
    'cr/review': {
      stepIndex: 1,
      kind: 'gate_cycle',
      activityType: null,
      statusOnEntry: 'design',
      status: 'success',
      cycle: 2,
    },
    'cr/plan': {
      stepIndex: 2,
      kind: 'activity',
      activityType: 'release_planner',
      statusOnEntry: 'planning',
      status: 'running',
      cycle: 1,
    },
  };
  state.gates['cr/review'] = {
    cycle: 2,
    at: 'done',
    reviewRounds: 2,
    checkFailures: 1,
    roundAllowance: 5,
    checkAllowance: 5,
    decisions: { reviewer: { recordId: 'review-2', verdict: 'approved', status: 'success' } },
    failedListRef: { kind: 'failed_list', id: 'failed-1' },
    escalationPublished: true,
    mustFixOutstanding: false,
    noVerdictRef: null,
    producerPanelSeats: [],
    outcome: 'passed',
    overrideRef: null,
  };
  state.position = {
    ...state.position,
    crStepKey: 'cr/plan',
    crStepIndex: 2,
    activityType: 'release_planner',
    cycle: 1,
  };
  return state;
}

// A batch as a correction saved it before version 2 (its doer side `planner`): seeds copy old CRs.
function correctionBatch(): Version1DesignCorrectionBatch {
  const failed = {
    source: 'reviewer' as const,
    reviewer: 'plan_review_l2',
    producer: 'solution_architect',
    obligationId: 'design#1',
    ledgerDigest: 'ledger',
    deliveryRecordId: 'design-2',
    reason: 'Correct this design',
    toHold: null,
    anchor: null,
    findingId: 'F1',
  };
  return {
    version: 1,
    operationKey: JSON.stringify([7, 'cr/review', 3, ['source-review']]),
    origin: {
      generation: 7,
      gateStepKey: 'cr/review',
      cycle: 3,
      definitionHash: 'frozen-definition',
    },
    originalFailedList: [failed],
    entries: [
      {
        originalIndex: 0,
        originalEntryId: failedEntryId(failed, 0),
        sourceReviewRecordId: 'source-review',
      },
    ],
    targets: [
      {
        stepKey: 'cr/design',
        activityType: 'solution_architect',
        stepIndex: 0,
        reviewGateKey: 'cr/review',
        entryIndexes: [0],
        base: {
          stepKey: 'cr/design',
          activityType: 'solution_architect',
          recordId: 'design-2',
          payloadDigest: 'payload-digest',
          ledgerDigest: 'ledger',
        },
      },
    ],
    planner: { stepKey: 'cr/plan', entryIndexes: [], base: null },
    rewindStepKey: 'cr/design',
    rewindStepIndex: 0,
    clearStepKeys: ['cr/design', 'cr/review', 'cr/plan'],
    oldPhaseIds: ['historical-phase'],
    assurance: { level: 3, pinned: false, oneWayDoor: true },
    budgets: {},
  };
}

function record(
  id: string,
  inputData: Record<string, unknown> = {},
): SeedRecord & { changeRequestId: string } {
  return {
    id,
    changeRequestId: 'old-cr',
    stepIndex: 0,
    activityType: 'solution_architect',
    status: 'success',
    attemptNumber: 1,
    inputData,
    outputData: null,
    errorMessage: null,
    deliveredSha: 'sha',
    startedAt: null,
    completedAt: null,
  };
}

function correctionState(): CrProgressState {
  const state = stateAtBoundary(checkpoint(), 1);
  state.designCorrectionHistoryRef = { kind: 'record_bundle', id: 'batch' };
  return state;
}

describe('checkpoint seeds', () => {
  it('uses the clearing table at its boundary while keeping completed gate memory', () => {
    const source = checkpoint();
    const seed = stateAtBoundary(source, 1);
    expect(seed.gates['cr/review']).toEqual(source.gates['cr/review']);
    expect(seed.steps['cr/design']).toEqual(source.steps['cr/design']);
    expect(seed.steps['cr/plan']).toMatchObject({ status: 'pending', cycle: 0 });
    expect(seed.position).toMatchObject({ crStepKey: 'cr/plan', cycle: 0 });
    expect(source.steps['cr/plan']?.status).toBe('running');
    expect(seed.definitionHash).toBe('frozen-definition');
  });
  it('refuses a boundary with no remaining executable step', () => {
    expect(() => stateAtBoundary(checkpoint(), 2)).toThrow('no step');
  });
  it('loads full immutable evidence transitively without embedding prose in the checkpoint', async () => {
    const state = stateAtBoundary(checkpoint(), 1);
    const prose = 'full failed-list detail 🦊'.repeat(20_000);
    const payloads = new Map([
      [
        'result-2',
        {
          result: { outputData: { summary: 'design' } },
          failed: { kind: 'failed_list', id: 'failed-1' },
        },
      ],
      ['failed-1', { comments: prose }],
    ]);
    const evidence = await seedEvidenceOf(state, {
      load: (_crId, id) => {
        const row = payloads.get(id);
        if (row === undefined) return Promise.reject(new Error('missing evidence'));
        return Promise.resolve(row);
      },
    });
    expect(evidence).toHaveLength(2);
    expect(evidence.find((row) => row.id === 'failed-1')?.payload['comments']).toBe(prose);
    expect(JSON.stringify(state)).not.toContain(prose);
  });
  it('rekeys every immutable record/evidence reference for a new CR, preserving review counters', async () => {
    const state = stateAtBoundary(checkpoint(), 1);
    const evidence = [
      {
        id: 'result-2',
        kind: 'record_bundle',
        payload: {
          changeRequestId: 'old-cr',
          failed: { kind: 'failed_list', id: 'failed-1' },
        },
      },
      {
        id: 'failed-1',
        kind: 'failed_list',
        payload: { comments: 'old-cr', outputData: { summary: 'design-2', id: 'design-2' } },
      },
    ];
    const saved: Record<string, unknown>[] = [];
    const seed = await remapSeedState({
      state,
      evidence,
      newCrId: 'new-cr',
      recordIds: new Map([
        ['design-2', 'new-design'],
        ['review-2', 'new-review'],
      ]),
      store: {
        save: (row) => {
          saved.push(row.payload);
          return Promise.resolve({
            id: `new-${row.key.slice(5)}`,
            createdAt: '2026-10-23T12:00:00.000Z',
          });
        },
      },
    });
    expect(seed).toMatchObject({ crId: 'new-cr', generation: 0, seq: 1, executionEpoch: 0 });
    expect(seed.steps['cr/design']).toMatchObject({
      resultRef: { id: 'new-result-2' },
      assuranceLevel: 3,
    });
    expect(seed.gates['cr/review']).toMatchObject({
      reviewRounds: 2,
      checkFailures: 1,
      failedListRef: { id: 'new-failed-1' },
      decisions: { reviewer: { recordId: 'new-review' } },
    });
    expect(saved).toContainEqual({
      changeRequestId: 'new-cr',
      failed: { kind: 'failed_list', id: 'new-failed-1' },
    });
    expect(saved).toContainEqual({
      comments: 'old-cr',
      outputData: { summary: 'design-2', id: 'design-2' },
    });
    expect(seed).not.toHaveProperty('priorResults');
  });
  it('refuses missing activity mappings before persisting any seed evidence', async () => {
    let saved = 0;
    await expect(
      remapSeedState({
        state: stateAtBoundary(checkpoint(), 1),
        evidence: [],
        newCrId: 'new-cr',
        recordIds: new Map([['design-2', 'new-design']]),
        store: {
          save: () => {
            saved++;
            return Promise.reject(new Error('must not save'));
          },
        },
      }),
    ).rejects.toThrow('review-2');
    expect(saved).toBe(0);
  });
  it('fails if a referenced owning evidence row is missing', async () => {
    await expect(
      remapSeedState({
        state: stateAtBoundary(checkpoint(), 1),
        evidence: [],
        newCrId: 'new-cr',
        recordIds: new Map(),
        store: {
          save: () => Promise.reject(new Error('should not save')),
        },
      }),
    ).rejects.toThrow('missing');
  });
});

const evidence = () =>
  new Map<string, Record<string, unknown>>([
    ['result-2', { recordIds: ['design-2'] }],
    ['failed-1', { comments: 'Keep exact original prose: old-cr source-review' }],
    ['batch', { batch: correctionBatch() }],
  ]);
const loader = (rows: ReadonlyMap<string, Record<string, unknown>>) => ({
  load: (_crId: string, id: string) => {
    const payload = rows.get(id);
    return payload === undefined
      ? Promise.reject(new Error(`missing ${id}`))
      : Promise.resolve(payload);
  },
});
function historicalControl(): CrControlInputRow {
  return {
    createdAt: '2026-10-23T00:00:00.000Z',
    changeRequestId: 'old-cr',
    input: {
      id: 'override',
      kind: 'override',
      by: 'person',
      reasonRef: { kind: 'control', id: 'override' },
      source: { kind: 'control', id: 'override' },
      generation: 7,
      parkId: 'old-park',
      position: { stepKey: 'cr/review', cycle: 3, seq: 30 },
    },
    data: { reason: 'Do not alter old-cr or source-review in this prose' },
    disposition: 'applied',
    receipt: { accepted: true, applied: true, inputId: 'override', generation: 7, seq: 31 },
  };
}
describe('correction-aware seed closure and restore', () => {
  it('retains exact override control bytes in historical event evidence without recreating an input', async () => {
    const source = checkpoint();
    const gate = source.gates['cr/review'];
    if (gate === undefined) throw new Error('missing gate');
    gate.overrideRef = { kind: 'control', id: 'override' };
    const control = historicalControl();
    const captured = await seedSnapshotAtBoundary(source, 1, loader(evidence()), {
      read: () => Promise.resolve(control),
    });
    expect(captured.state.gates['cr/review']?.overrideRef).toMatchObject({
      kind: 'event',
      id: 'seed-control-history:override',
    });
    expect(captured.state.inputs).toEqual([]);
    const row = captured.evidence.find((item) => item.id === 'seed-control-history:override');
    expect(row?.payload).toEqual({
      purpose: 'seed_control_history',
      version: 1,
      sourceCR: 'old-cr',
      sourceInputId: 'override',
      sourceControl: control,
    });
    const saved: Record<string, unknown>[] = [];
    const restored = await remapSeedState({
      state: captured.state,
      evidence: captured.evidence,
      newCrId: 'new-cr',
      recordIds: new Map([
        ['design-2', 'new-design'],
        ['review-2', 'new-review'],
      ]),
      store: {
        save: (item) => {
          saved.push(item.payload);
          return Promise.resolve({ id: `new-${item.key}`, createdAt: '2026-10-23T00:00:00.000Z' });
        },
      },
    });
    expect(restored.inputs).toEqual([]);
    expect(restored.gates['cr/review']?.overrideRef?.kind).toBe('event');
    expect(
      saved.find((item) => item['purpose'] === 'seed_control_history')?.['sourceControl'],
    ).toEqual(control);
  });
  it.each([
    'missing',
    'foreign',
  ] as const)('refuses %s historical control provenance before seed writes', async (kind) => {
    const source = checkpoint();
    const gate = source.gates['cr/review'];
    if (gate === undefined) throw new Error('missing gate');
    gate.overrideRef = { kind: 'control', id: 'override' };
    await expect(
      seedSnapshotAtBoundary(source, 1, loader(evidence()), {
        read: () =>
          Promise.resolve(
            kind === 'missing' ? null : { ...historicalControl(), changeRequestId: 'foreign-cr' },
          ),
      }),
    ).rejects.toThrow('missing or foreign');
  });
  it('closes exact rejected reviews and cyclic record input bases beyond an early boundary', async () => {
    const selected = record('design-2', {
      designCorrection: {
        operationKey: correctionBatch().operationKey,
        base: { recordId: 'old-plan' },
      },
    });
    const closure = await seedCaptureClosure({
      state: correctionState(),
      selected: [selected],
      candidates: [
        selected,
        record('review-2'),
        record('source-review'),
        record('old-plan', { reviewedDeliveries: [{ recordId: 'design-2' }] }),
      ],
      store: loader(evidence()),
    });
    expect(closure.records.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'design-2',
      'old-plan',
      'review-2',
      'source-review',
    ]);
    expect(closure.evidence.map((row) => row.id).toSorted((a, b) => a.localeCompare(b))).toEqual([
      'batch',
      'failed-1',
      'result-2',
    ]);
  });
  it('snapshots unflushed live progress before retiring current correction and execution authority', async () => {
    const source = checkpoint();
    source.generation = 7;
    source.executionEpoch = 5;
    source.designCorrectionHistoryRef = { kind: 'record_bundle', id: 'previous-progress' };
    source.designCorrection = {
      ref: { kind: 'record_bundle', id: 'batch' },
      stage: 'reopened',
      generation: 7,
      executionEpoch: 5,
      originGateKey: 'cr/review',
      targetKeys: ['cr/design'],
      progress: {
        'cr/design': {
          stage: 'delivered',
          reviewGateKey: 'cr/review',
          minimumReviewCycle: 4,
          deliveryRef: { kind: 'activity_record', id: 'new-design' },
        },
      },
    };
    const rows = evidence();
    rows.set('previous-progress', { previousRef: { kind: 'record_bundle', id: 'older-batch' } });
    rows.set('older-batch', { comments: 'historical chain' });
    const captured = await seedSnapshotAtBoundary(source, 1, loader(rows));
    expect(captured.state).not.toHaveProperty('designCorrection');
    expect(captured.state.steps['cr/plan']).toMatchObject({ status: 'pending' });
    const journal = captured.evidence.find(
      (row) => row.id === captured.state.designCorrectionHistoryRef?.id,
    );
    expect(journal?.payload).toMatchObject({
      purpose: 'design_correction_progress',
      generation: 7,
      executionEpoch: 5,
      batchRef: { id: 'batch' },
      previousRef: { id: 'previous-progress' },
      progress: { 'cr/design': { stage: 'delivered', deliveryRef: { id: 'new-design' } } },
    });
    expect(captured.evidence.some((row) => row.id === 'older-batch')).toBe(true);
    expect(source.designCorrection.progress?.['cr/design']?.stage).toBe('delivered');
  });
  it('remaps historical provenance and operation identity while preserving original generation and payload bytes', async () => {
    const saved = new Map<string, Record<string, unknown>>();
    const rows = evidence();
    const mappings = new Map([
      ['design-2', 'new-design'],
      ['review-2', 'new-review'],
      ['source-review', 'new-source-review'],
      ['old-plan', 'new-old-plan'],
    ]);
    const restored = await remapSeedBundle({
      state: correctionState(),
      evidence: [...rows].map(([id, payload]) => ({
        id,
        kind: id === 'failed-1' ? 'failed_list' : 'record_bundle',
        payload,
      })),
      newCrId: 'new-cr',
      recordIds: mappings,
      store: {
        save: (row) => {
          saved.set(row.key, row.payload);
          return Promise.resolve({ id: `new-${row.key}`, createdAt: '2026-10-23T00:00:00.000Z' });
        },
      },
    });
    expect(saved.get('seed:batch')).toMatchObject({
      batch: {
        origin: { generation: 7 },
        operationKey: JSON.stringify([7, 'cr/review', 3, ['new-source-review']]),
        entries: [{ sourceReviewRecordId: 'new-source-review' }],
        targets: [{ base: { recordId: 'new-design', payloadDigest: 'payload-digest' } }],
        oldPhaseIds: ['historical-phase'],
      },
    });
    expect(restored.state).toMatchObject({ crId: 'new-cr', generation: 0, executionEpoch: 0 });
    expect(restored.state).not.toHaveProperty('designCorrection');
    const input = remapSeedInput({
      oldCrId: 'old-cr',
      newCrId: 'new-cr',
      recordIds: mappings,
      evidenceIds: restored.evidenceIds,
      inputData: {
        changeRequestId: 'old-cr',
        designCorrection: {
          operationKey: correctionBatch().operationKey,
          base: correctionBatch().targets[0]?.base,
        },
        reviewedDeliveries: [{ recordId: 'old-plan' }],
        panel: { memberRecordIds: ['design-2', 'review-2'] },
        outputData: { recordId: 'design-2', summary: 'source-review old-cr' },
        budgetContinuationOwner: { changeRequestId: 'old-cr', activityRecordId: 'design-2' },
        hydrateFrom: 'old-plan',
        answerTo: 'old-ask',
        stepInId: 'old-step-in',
        carryOnRecordId: 'old-plan',
      },
    });
    expect(input).toMatchObject({
      changeRequestId: 'new-cr',
      designCorrection: {
        operationKey: JSON.stringify([7, 'cr/review', 3, ['new-source-review']]),
        base: { recordId: 'new-design' },
      },
      reviewedDeliveries: [{ recordId: 'new-old-plan' }],
      panel: { memberRecordIds: ['new-design', 'new-review'] },
      outputData: { recordId: 'design-2', summary: 'source-review old-cr' },
    });
    for (const field of [
      'budgetContinuationOwner',
      'hydrateFrom',
      'answerTo',
      'stepInId',
      'carryOnRecordId',
    ])
      expect(input).not.toHaveProperty(field);
  });
  it.each([
    'duplicate',
    'foreign',
    'missing',
  ] as const)('refuses %s record closure without writing evidence', async (failure) => {
    const candidates = [record('design-2'), record('review-2'), record('source-review')];
    if (failure === 'duplicate') candidates.push(record('design-2'));
    if (failure === 'foreign')
      candidates[0] = { ...record('design-2'), changeRequestId: 'foreign-cr' };
    if (failure === 'missing') candidates.pop();
    await expect(
      seedCaptureClosure({
        state: correctionState(),
        selected: [record('design-2')],
        candidates,
        store: loader(evidence()),
      }),
    ).rejects.toThrow(failure === 'missing' ? 'source-review' : failure);
  });
  it('refuses malformed operation provenance before any restore save', async () => {
    let writes = 0;
    const batch = {
      ...correctionBatch(),
      operationKey: JSON.stringify([8, 'cr/review', 3, ['source-review']]),
    };
    const invalid = evidence();
    invalid.set('batch', { batch });
    await expect(
      remapSeedState({
        state: correctionState(),
        evidence: [...invalid].map(([id, payload]) => ({
          id,
          kind: id === 'failed-1' ? 'failed_list' : 'record_bundle',
          payload,
        })),
        newCrId: 'new-cr',
        recordIds: new Map([
          ['design-2', 'new-design'],
          ['review-2', 'new-review'],
          ['source-review', 'new-source-review'],
        ]),
        store: {
          save: () => {
            writes++;
            return Promise.reject(new Error('must not save'));
          },
        },
      }),
    ).rejects.toThrow('historical provenance');
    expect(writes).toBe(0);
  });
  it('preserves a historical checkpoint digest but refuses it as a fresh execution owner', async () => {
    const owner: BudgetContinuationOwner = {
      workflowId: 'old-workflow',
      changeRequestId: 'old-cr',
      generation: 7,
      executionEpoch: 5,
      stepKey: 'cr/design',
      cycle: 2,
      activityType: 'developer',
      activityRecordId: 'design-2',
      seat: { kind: 'single', key: 'main' },
    };
    const snapshot = {
      payload: { summary: 'old-cr design-2' },
      draft: { recordId: 'design-2' },
      report: { costUsd: 1 },
      agentSessionId: 'old-session',
    };
    const storedCheckpoint = {
      purpose: 'budget_checkpoint',
      version: 1,
      owner,
      ...snapshot,
      digest: digestOf({ owner, ...snapshot }),
    };
    const state = stateAtBoundary(checkpoint(), 1);
    const step = state.steps['cr/design'];
    if (step === undefined) throw new Error('missing step');
    step.continuationRef = { kind: 'record_bundle', id: 'checkpoint' };
    const rows = evidence();
    rows.delete('batch');
    rows.set('checkpoint', storedCheckpoint);
    const saved: Record<string, unknown>[] = [];
    await remapSeedState({
      state,
      evidence: [...rows].map(([id, payload]) => ({
        id,
        kind: id === 'failed-1' ? 'failed_list' : 'record_bundle',
        payload,
      })),
      newCrId: 'new-cr',
      recordIds: new Map([
        ['design-2', 'new-design'],
        ['review-2', 'new-review'],
      ]),
      store: {
        save: (item) => {
          saved.push(item.payload);
          return Promise.resolve({ id: `new-${item.key}`, createdAt: '2026-10-23T00:00:00.000Z' });
        },
      },
    });
    const historical = saved.find((item) => item['purpose'] === 'budget_checkpoint');
    expect(historical).toEqual(storedCheckpoint);
    expect(decodeBudgetContinuationCheckpoint(historical, owner, 100_000)).toEqual(snapshot);
    expect(() =>
      decodeBudgetContinuationCheckpoint(
        historical,
        {
          ...owner,
          changeRequestId: 'new-cr',
          activityRecordId: 'new-design',
          generation: 0,
          executionEpoch: 0,
        },
        100_000,
      ),
    ).toThrow('owner or digest');
  });
});

describe('a seeded delivery names its upstream in the new change request', () => {
  it('carries each upstream record id over and leaves the rest of the output as it was', async () => {
    const { remapSeedOutput } = await import('../../../src/change-requests/core/seeds/state.js');
    const ids = new Map([['old-design', 'new-design']]);
    expect(
      remapSeedOutput(
        { summary: ['kept'], upstream: [{ level: 'architect', recordId: 'old-design' }] },
        ids,
      ),
    ).toEqual({ summary: ['kept'], upstream: [{ level: 'architect', recordId: 'new-design' }] });
    expect(remapSeedOutput({ summary: ['kept'] }, ids)).toEqual({ summary: ['kept'] });
    expect(remapSeedOutput(null, ids)).toBeNull();
  });
});
