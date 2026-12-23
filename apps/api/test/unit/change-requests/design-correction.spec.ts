import { describe, expect, it } from 'vitest';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  asVersion1Batch,
  type CorrectionDelivery,
  correctionProducerOf,
  correctionSubset,
  type DesignCorrectionInput,
  planDesignCorrection,
} from '../../../src/change-requests/core/review-protocol/design-correction.js';
import { decodeDesignCorrectionBatch } from '../../../src/change-requests/core/review-protocol/design-correction-evidence.js';
import type {
  FailedEntry,
  RoundVerdict,
} from '../../../src/change-requests/core/review-protocol/failed-list.js';
import { findingOrigin } from '../../../src/change-requests/core/review-protocol/finding-projection.js';

function entry(
  producer: string,
  over: Partial<Extract<FailedEntry, { source: 'reviewer' }>> = {},
): FailedEntry {
  return {
    source: 'reviewer',
    reviewer: 'plan_review_l2',
    producer,
    obligationId: 'design#1',
    ledgerDigest: `${producer}-ledger`,
    deliveryRecordId: `${producer}-accepted`,
    reason: 'Fix the design claim',
    toHold: 'The behavior is specified',
    anchor: 'overview',
    findingId: 'F1',
    ...over,
  };
}
function verdict(entries: FailedEntry[], recordId = 'review-one'): RoundVerdict {
  return { validator: 'plan_review_l2', recordId, outputData: { failedList: entries } };
}
function fixture(entries = [entry('detailed_design')]): DesignCorrectionInput {
  const definition = buildDefaultDefinition('cr');
  const deliveries: CorrectionDelivery[] = definition.steps.flatMap((step) =>
    step.kind === 'activity' &&
    ['solution_architect', 'detailed_design', 'release_planner'].includes(step.activityType)
      ? [
          {
            stepKey: `cr/${step.id}`,
            activityType: step.activityType,
            recordId: `${step.activityType}-accepted`,
            payloadDigest: `${step.activityType}-payload`,
            ledgerDigest: `${step.activityType}-ledger`,
          },
        ]
      : [],
  );
  const gate = definition.steps.find(
    (step) => step.kind === 'gate_cycle' && step.config.producerActivityType === 'release_planner',
  );
  if (gate === undefined) throw new Error('missing plan gate');
  return {
    definition,
    definitionHash: 'frozen',
    generation: 3,
    gateStepKey: `cr/${gate.id}`,
    cycle: 5,
    rejected: [verdict(entries)],
    deliveries,
    oldPhaseIds: ['old-phase'],
    assurance: { level: 3, pinned: true, oneWayDoor: true },
    budgets: {},
  };
}

function typedDesignReason(recordId = 'detailed_design-accepted'): FailedEntry {
  return {
    source: 'verifier',
    reviewer: 'plan_review_l2',
    recordId: 'review-one',
    output: 'The accepted design condition requires upstream correction',
    files: [],
    completion: {
      assessmentDigest: 'assessment-1',
      action: {
        reasonId: 'requirement.condition_failed',
        conditionId: 'requirement:R1@design',
        owner: { level: 'detailed_design', recordId, capability: 'design_correction' },
        permittedWork: [],
      },
    },
  };
}

describe('frozen plan-to-design correction routing', () => {
  it('retains same-obligation sibling origins in correction evidence and rejects a foreign or repeated origin', () => {
    const siblings = ['one', 'two'].map((findingId) =>
      entry('detailed_design', {
        findingId,
        origin: findingOrigin('review-one', findingId),
        target: 'summary',
        files: ['src/a.ts', 'src/b.ts'],
        problem: 'missing check',
      }),
    );
    const batch = planDesignCorrection(fixture(siblings));
    if (batch === null) throw new Error('missing correction');
    expect(decodeDesignCorrectionBatch(batch).originalFailedList).toEqual(siblings);
    expect(batch.targets[0]?.entryIndexes).toEqual([0, 1]);
    expect(() =>
      decodeDesignCorrectionBatch({
        ...batch,
        entries: batch.entries.map((item) => ({ ...item, sourceReviewRecordId: 'other' })),
      }),
    ).toThrow();
    expect(() => planDesignCorrection(fixture([...siblings, ...siblings]))).toThrow();
    expect(() =>
      planDesignCorrection({ ...fixture(siblings), rejected: [verdict(siblings, 'other')] }),
    ).toThrow();
  });

  it.each([
    'solution_architect',
    'detailed_design',
  ])('reopens only %s with its exact accepted base and review gate', (producer) => {
    const input = fixture([entry(producer)]);
    const batch = planDesignCorrection(input);
    expect(batch?.targets).toHaveLength(1);
    expect(batch?.targets[0]).toMatchObject({
      activityType: producer,
      base: {
        recordId: `${producer}-accepted`,
        payloadDigest: `${producer}-payload`,
        ledgerDigest: `${producer}-ledger`,
      },
      entryIndexes: [0],
    });
    expect(batch?.rewindStepKey).toBe(batch?.targets[0]?.stepKey);
    expect(batch?.producer.entryIndexes).toEqual([]);
    expect(batch?.producer.base).toBeNull();
    // Version 2 names its doer side's activity type: the plan gate's producer, off its row.
    expect(batch?.version).toBe(2);
    expect(batch?.producer.activityType).toBe('release_planner');
    expect(batch?.assurance).toEqual(input.assurance);
    expect(batch?.oldPhaseIds).toEqual(['old-phase']);
  });

  it('joins a typed design reason to the existing exact reviewed target without sending it to the planner remainder', () => {
    const input = {
      ...fixture([entry('detailed_design'), typedDesignReason()]),
      completionReasons: true,
    };
    const batch = planDesignCorrection(input);
    expect(batch?.targets[0]?.entryIndexes).toEqual([0, 1]);
    if (batch === null) throw new Error('missing typed correction');
    expect(decodeDesignCorrectionBatch(batch)).toEqual(batch);
    expect(batch.targets[0]?.base.recordId).toBe('detailed_design-accepted');
    expect(batch.producer.entryIndexes).toEqual([]);
    expect(batch.originalFailedList[1]).toMatchObject({
      source: 'verifier',
      completion: { assessmentDigest: 'assessment-1' },
    });
    expect(
      planDesignCorrection({ ...input, rejected: [verdict([typedDesignReason()])] }),
    ).toBeNull();
    const historical = planDesignCorrection({ ...input, completionReasons: false });
    expect(historical?.targets[0]?.entryIndexes).toEqual([0]);
    expect(historical?.originalFailedList).toHaveLength(1);
  });

  it('a typed design reason with another accepted record cannot borrow an unrelated reviewer ledger', () => {
    expect(
      planDesignCorrection({
        ...fixture([entry('detailed_design'), typedDesignReason('unreviewed-design')]),
        completionReasons: true,
      }),
    ).toBeNull();
  });
  it('requires the typed owner level to match the exact target frozen review gate', () => {
    const typed = typedDesignReason();
    if (typed.source !== 'verifier' || typed.completion === undefined) throw new Error('fixture');
    typed.completion.action.owner.level = 'another-level';
    expect(
      planDesignCorrection({
        ...fixture([entry('detailed_design'), typed]),
        completionReasons: true,
      }),
    ).toBeNull();
  });

  it('partitions both designs and every planner remainder without dropping duplicate finding IDs', () => {
    const input = fixture([
      entry('detailed_design'),
      entry('release_planner'),
      entry('solution_architect'),
      entry('detailed_design'),
    ]);
    const rejected = [
      ...input.rejected,
      {
        validator: 'plan_review_l3',
        recordId: 'review-two',
        byPerson: true,
        outputData: { comments: 'Keep this owner comment too.' },
      },
    ];
    const batch = planDesignCorrection({ ...input, rejected });
    expect(batch?.targets.map((target) => [target.activityType, target.entryIndexes])).toEqual([
      ['solution_architect', [2]],
      ['detailed_design', [0, 3]],
    ]);
    expect(batch?.producer.entryIndexes).toEqual([1, 4]);
    expect(batch?.producer.base?.recordId).toBe('release_planner-accepted');
    expect(batch?.originalFailedList).toHaveLength(5);
    expect(batch?.entries.map((item) => [item.originalIndex, item.sourceReviewRecordId])).toEqual([
      [0, 'review-one'],
      [1, 'review-one'],
      [2, 'review-one'],
      [3, 'review-one'],
      [4, 'review-two'],
    ]);
    if (batch === null) throw new Error('missing correction batch');
    expect(correctionSubset(batch, batch.targets[1]?.entryIndexes ?? [])).toEqual([
      entry('detailed_design'),
      entry('detailed_design'),
    ]);
  });

  it('keeps plan-only and non-plan-gate rejections on their existing producer', () => {
    expect(planDesignCorrection(fixture([entry('release_planner')]))).toBeNull();
    const input = fixture();
    const gate = input.definition.steps.find(
      (step) =>
        step.kind === 'gate_cycle' && step.config.producerActivityType === 'solution_architect',
    );
    expect(planDesignCorrection({ ...input, gateStepKey: `cr/${gate?.id}` })).toBeNull();
  });

  it('uses frozen ordering and IDs instead of current default positions', () => {
    const input = fixture([entry('detailed_design'), entry('solution_architect')]);
    for (const step of input.definition.steps) {
      step.stepIndex += 30;
      step.id = `frozen-${step.id}`;
    }
    const deliveries = input.deliveries.map((delivery) => ({
      ...delivery,
      stepKey: delivery.stepKey.replace('cr/', 'cr/frozen-'),
    }));
    const batch = planDesignCorrection({
      ...input,
      gateStepKey: input.gateStepKey.replace('cr/', 'cr/frozen-'),
      deliveries,
    });
    expect(batch?.rewindStepIndex).toBe(32);
    expect(batch?.targets[0]?.stepKey).toContain('frozen-');
    expect(batch?.clearStepKeys).not.toContain('cr/frozen-default-cr-1');
  });

  it.each(['missing', 'ambiguous'] as const)('refuses a %s producer opening', (mode) => {
    const input = fixture();
    const opening = input.definition.steps.find(
      (step) => step.kind === 'activity' && step.activityType === 'detailed_design',
    );
    if (opening === undefined) throw new Error('missing fixture opening');
    input.definition.steps = input.definition.steps.filter((step) => step.id !== opening.id);
    if (mode === 'ambiguous')
      input.definition.steps.push(opening, { ...opening, id: 'other-opening' });
    expect(() => planDesignCorrection(input)).toThrow('opening is missing or ambiguous');
  });

  it.each(['missing', 'ambiguous'] as const)('refuses a %s review gate', (mode) => {
    const input = fixture();
    const review = input.definition.steps.find(
      (step) =>
        step.kind === 'gate_cycle' && step.config.producerActivityType === 'detailed_design',
    );
    if (review === undefined) throw new Error('missing fixture review');
    input.definition.steps = input.definition.steps.filter((step) => step.id !== review.id);
    if (mode === 'ambiguous')
      input.definition.steps.push(review, { ...review, id: 'other-review' });
    expect(() => planDesignCorrection(input)).toThrow('review gate is missing or ambiguous');
  });

  it.each([
    { deliveryRecordId: 'newer-unreviewed' },
    { ledgerDigest: 'different-ledger' },
    { ledgerDigest: null },
  ])('refuses mismatched reviewed provenance %j', (change) => {
    expect(() => planDesignCorrection(fixture([entry('detailed_design', change)]))).toThrow(
      'differs from its accepted base',
    );
  });

  it('can resolve a historical null delivery only against exact accepted ownership and matching ledger', () => {
    const batch = planDesignCorrection(
      fixture([entry('detailed_design', { deliveryRecordId: null })]),
    );
    expect(batch?.targets[0]?.base.recordId).toBe('detailed_design-accepted');
  });

  it('refuses missing or duplicate accepted bases instead of choosing the latest', () => {
    const input = fixture();
    expect(() => planDesignCorrection({ ...input, deliveries: [] })).toThrow(
      'accepted delivery is missing or ambiguous',
    );
    expect(() =>
      planDesignCorrection({ ...input, deliveries: [...input.deliveries, ...input.deliveries] }),
    ).toThrow('accepted delivery is missing or ambiguous');
  });

  it('requires the exact planner base while a planner remainder is pending', () => {
    const input = fixture([entry('detailed_design'), entry('release_planner')]);
    expect(() =>
      planDesignCorrection({
        ...input,
        deliveries: input.deliveries.filter(
          (delivery) => delivery.activityType !== 'release_planner',
        ),
      }),
    ).toThrow('release_planner accepted delivery');
  });

  it('retains source identity and immutable snapshots across caller mutation', () => {
    const input = fixture();
    const batch = planDesignCorrection(input);
    expect(planDesignCorrection(input)?.operationKey).toBe(batch?.operationKey);
    const other = planDesignCorrection({
      ...input,
      rejected: [verdict([entry('detailed_design')], 'new-review')],
    });
    expect(other?.operationKey).not.toBe(batch?.operationKey);
    if (batch === null) throw new Error('missing correction batch');
    const subset = correctionSubset(batch, [0]);
    expect(subset).toEqual(batch.originalFailedList);
    expect(subset[0]).not.toBe(batch.originalFailedList[0]);
    expect(() => correctionSubset(batch, [99])).toThrow('subset index is unavailable');
  });
});

function batch() {
  const planned = planDesignCorrection(
    fixture([entry('detailed_design'), entry('release_planner')]),
  );
  if (planned === null) throw new Error('missing batch');
  const value = structuredClone(planned);
  return {
    ...value,
    originalFailedList: [...value.originalFailedList],
    entries: value.entries.map((item) => ({ ...item })),
    targets: value.targets.map((item) => ({ ...item, entryIndexes: [...item.entryIndexes] })),
    producer: { ...value.producer, entryIndexes: [...value.producer.entryIndexes] },
  };
}

// The same batch as a history recorded before version 2 saved it (`planner`, no activity type).
function version1Batch() {
  const planned = planDesignCorrection(
    fixture([entry('detailed_design'), entry('release_planner')]),
  );
  if (planned === null) throw new Error('missing batch');
  const value = structuredClone(asVersion1Batch(planned));
  return { ...value, planner: { ...value.planner, entryIndexes: [...value.planner.entryIndexes] } };
}

describe('durable correction batch boundary', () => {
  it('round trips every retained finding and distinct payload/ledger identity', () => {
    expect(decodeDesignCorrectionBatch(batch())).toMatchObject({
      version: 2,
      targets: [
        {
          base: {
            payloadDigest: 'detailed_design-payload',
            ledgerDigest: 'detailed_design-ledger',
          },
        },
      ],
      producer: { activityType: 'release_planner', entryIndexes: [1] },
    });
  });
  it('reads a version-1 batch saved with `planner`: its doer side under `producer`, as saved', () => {
    const saved = version1Batch();
    expect(saved).not.toHaveProperty('producer');
    const decoded = decodeDesignCorrectionBatch(saved);
    expect(decoded).toMatchObject({ version: 1, producer: saved.planner });
    expect(decoded).not.toHaveProperty('planner');
    // The accessor reads either spelling the same, the recorded one included.
    expect(correctionProducerOf(saved)).toEqual(correctionProducerOf(decoded));
    // Version 1 is version 2's bytes with `planner` in `producer`'s place and no activity type.
    const planned = planDesignCorrection(
      fixture([entry('detailed_design'), entry('release_planner')]),
    );
    if (planned === null) throw new Error('missing batch');
    const { activityType, ...side } = planned.producer;
    expect(activityType).toBe('release_planner');
    expect(JSON.stringify(asVersion1Batch(planned))).toBe(
      JSON.stringify({ ...planned, version: 1, producer: undefined }).replace(
        '"rewindStepKey"',
        `"planner":${JSON.stringify(side)},"rewindStepKey"`,
      ),
    );
  });
  it.each([
    (value: ReturnType<typeof version1Batch>) => {
      value.planner.entryIndexes = [];
    },
    (value: ReturnType<typeof version1Batch>) => {
      value.planner.base = null;
    },
    (value: ReturnType<typeof version1Batch>) => {
      value.planner = {
        ...value.planner,
        base: value.planner.base && { ...value.planner.base, activityType: 'detailed_design' },
      };
    },
  ])('refuses a version-1 batch whose `planner` side lost its provenance %#', (corrupt) => {
    const value = version1Batch();
    corrupt(value);
    expect(() => decodeDesignCorrectionBatch(value)).toThrow();
  });
  it.each([
    (value: ReturnType<typeof batch>) => {
      value.producer.entryIndexes = [];
    },
    (value: ReturnType<typeof batch>) => {
      value.producer.entryIndexes = [0];
    },
    (value: ReturnType<typeof batch>) => {
      first(value.entries).originalEntryId = 'renamed';
    },
    (value: ReturnType<typeof batch>) => {
      first(value.entries).sourceReviewRecordId = '';
    },
    (value: ReturnType<typeof batch>) => {
      first(value.targets).base = { ...first(value.targets).base, ledgerDigest: 'different' };
    },
    (value: ReturnType<typeof batch>) => {
      first(value.targets).base = { ...first(value.targets).base, recordId: 'newer' };
    },
    (value: ReturnType<typeof batch>) => {
      value.producer.base = null;
    },
    (value: ReturnType<typeof batch>) => {
      value.producer = { ...value.producer, activityType: 'detailed_design' };
    },
    (value: ReturnType<typeof batch>) => {
      value.rewindStepKey = 'cr/other';
    },
  ])('refuses malformed, lost or reassigned provenance %#', (corrupt) => {
    const value = batch();
    corrupt(value);
    expect(() => decodeDesignCorrectionBatch(value)).toThrow();
  });
});

function first<T>(values: readonly T[]): T {
  const value = values[0];
  if (value === undefined) throw new Error('missing declared fixture value');
  return value;
}
