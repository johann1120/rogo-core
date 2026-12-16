// A design correction's evidence read off the round's reviewer records (plan-review-on-the-shared-
// doer-reviewer-base 3.3, `designCorrectionEvidenceFn`): what the plan review's captured bundle held —
// the accepted deliveries with their saved digests, in level order, and the design gates'
// outstanding escapes — from the ids each reviewer of the round was handed (`inputData.upstream`,
// `inputData.reviewed`). Every reviewer must agree; each record must be one of this gate's
// reviewers in this cycle; a definition frozen without the level fields has no such gate.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActivityRecordRow } from '../../../src/change-requests/core/domain/activity-record.js';
import {
  type DefinitionSnapshot,
  hashDefinitions,
} from '../../../src/change-requests/core/domain/definition-snapshot.js';
import type { WorkflowStepRow } from '../../../src/change-requests/core/domain/workflow.js';
import { buildDefaultDefinition } from '../../../src/change-requests/core/pipeline/CodeWorkflowDefinitionService.js';
import {
  type DesignCorrectionEvidenceInput,
  readDesignCorrectionEvidence,
  reviewedIdentitiesOf,
} from '../../../src/change-requests/core/review-protocol/design-correction-evidence-read.js';
import type { StructuredContract } from '../../../src/change-requests/core/structured-contract/contract.js';
import {
  registerStructuredContract,
  unregisterStructuredContractForTest,
} from '../../../src/change-requests/core/structured-contract/registry.js';
import { obligationDigest } from '../../../src/governance/core/obligation-ledger/extract.js';
import { ledgerDigestOf } from '../../../src/governance/core/obligation-ledger/ledger.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';

const schema = z.object({ values: z.array(z.string()) });
// One doer contract serving the three design producers: the evidence read is about identities,
// owners and saved digests, not any level's payload.
const contract: StructuredContract<z.infer<typeof schema>, Record<string, never>> = {
  id: 'evidence-read-fixture@1',
  activityType: 'solution_architect',
  alsoServes: ['detailed_design', 'release_planner'],
  serverName: 'evidence-read-fixture',
  submitTool: 'submit_design',
  schema,
  buildTools: () => {
    throw new Error('This evidence reader never builds tools');
  },
  buildGateContext: () => Promise.resolve({}),
  gate: () => null,
  render: () => [],
  scenarios: ['full'],
  nullPayload: () => ({ values: [] }),
  toOutput: (payload) => ({
    shape: 'structured',
    summary: 'fixture',
    contractId: 'evidence-read-fixture@1',
    payload,
    documents: [],
  }),
  allowedTools: [],
  disallowedTools: [],
  reviewProtocol: {
    side: 'doer',
    anchorKinds: ['section'],
    contextOf: () => ({
      submittedBy: 'agent',
      run: { activityType: 'solution_architect', memberKey: null },
      round: 1,
    }),
    decisionsOf: () => [],
    whatChanged: () => [],
    partsOf: () => ['values'],
    partsAt: () => ['values'],
    partValue: (payload) => payload.values,
  },
};
beforeAll(() => {
  registerStructuredContract(contract);
});
afterAll(() => {
  unregisterStructuredContractForTest(contract.id);
});

const CR = 'cr-1';
const GATE = 'cr/default-cr-7';
const at = new Date('2026-11-09T12:00:00Z');

function ledger(text: string) {
  const item = {
    id: 'policy#1',
    documentId: 'policy',
    n: 1,
    text,
    level: 'must' as const,
    evidence: 'cite_file' as const,
    digest: obligationDigest('policy#1', 'must', text),
  };
  return { digest: ledgerDigestOf([item]), obligations: [item] };
}
function record(
  over: Partial<ActivityRecordRow> & Pick<ActivityRecordRow, 'id'>,
): ActivityRecordRow {
  return {
    changeRequestId: CR,
    phaseId: null,
    activityType: 'solution_architect',
    agentId: 'agent',
    status: 'success',
    attemptNumber: 1,
    maxAttempts: 3,
    inputData: null,
    outputData: null,
    errorMessage: null,
    correlationId: null,
    startedAt: at,
    completedAt: at,
    createdAt: at,
    updatedAt: at,
    ...over,
  };
}
function delivery(id: string, activityType: string, stepId: string, cycle = 1): ActivityRecordRow {
  return record({
    id,
    activityType,
    inputData: { stepKey: `${stepId}--${activityType}/cycle-${String(cycle)}` },
    outputData: {
      shape: 'structured',
      contractId: contract.id,
      payload: { values: [id] },
      obligationLedger: ledger(id),
    },
  });
}
const UPSTREAM = [
  { level: 'architect', recordId: 'design' },
  { level: 'detailed_design', recordId: 'detail' },
];
const REVIEWED = { level: 'planner', recordId: 'plan' };
function review(
  id: string,
  activityType = 'plan_review_l2',
  over: { cycle?: number; upstream?: unknown; reviewed?: unknown; stepKey?: string } = {},
): ActivityRecordRow {
  const cycle = over.cycle ?? 2;
  return record({
    id,
    activityType,
    inputData: {
      stepKey: over.stepKey ?? `default-cr-7--${activityType}/cycle-${String(cycle)}`,
      upstream: 'upstream' in over ? over.upstream : UPSTREAM,
      reviewed: 'reviewed' in over ? over.reviewed : REVIEWED,
    },
    outputData: { shape: 'structured', decision: 'rejected' },
  });
}
const DELIVERIES = [
  delivery('design', 'solution_architect', 'default-cr-2'),
  delivery('detail', 'detailed_design', 'default-cr-4'),
  delivery('plan', 'release_planner', 'default-cr-6'),
];

function definition(): DefinitionSnapshot {
  return { cr: buildDefaultDefinition('cr'), phase: buildDefaultDefinition('phase') };
}
function ports(records: ActivityRecordRow[], snapshot = definition()) {
  return {
    changeRequests: {
      readDefinition: () => Promise.resolve({ ...snapshot, hash: hashDefinitions(snapshot) }),
    },
    activityRecords: { listForChangeRequest: () => Promise.resolve(records) },
  };
}
function request(over: Partial<DesignCorrectionEvidenceInput> = {}): DesignCorrectionEvidenceInput {
  return {
    changeRequestId: CR,
    definitionHash: hashDefinitions(definition()),
    gateStepKey: GATE,
    cycle: 2,
    reviewRecordIds: ['review'],
    ...over,
  };
}
const saved = (id: string, activityType: string, stepKey: string) => ({
  stepKey,
  activityType,
  recordId: id,
  payloadDigest: payloadDigest({ values: [id] }),
  ledgerDigest: ledger(id).digest,
});
// The rows as a definition frozen before its gate rows carried their level.
function withoutLevels(rows: readonly WorkflowStepRow[]): WorkflowStepRow[] {
  return rows.map((row) => {
    if (row.kind !== 'gate_cycle') return row;
    const config = { ...row.config };
    delete config.levelId;
    delete config.levelParent;
    delete config.levelParentWhenSkipped;
    return { ...row, config };
  });
}

// A design reviewer's escape on `producer`'s delivery, as the design review records it.
function escapeOf(producer: string, findingId: string) {
  return {
    source: 'reviewer',
    reviewer: 'design_review_l2',
    producer,
    obligationId: `${producer}#1`,
    ledgerDigest: 'e'.repeat(64),
    deliveryRecordId: 'design',
    reason: 'The retry budget is never bounded.',
    toHold: 'Bound it.',
    anchor: 'overview',
    findingId,
    target: `overview ${findingId}`,
  };
}

const EXPECTED = [
  saved('design', 'solution_architect', 'cr/default-cr-2'),
  saved('detail', 'detailed_design', 'cr/default-cr-4'),
  saved('plan', 'release_planner', 'cr/default-cr-6'),
];

describe('design correction evidence off the round’s reviewer records (3.3)', () => {
  it('builds the accepted deliveries the reviewers were handed, in level order, with their saved digests', async () => {
    const records = [
      ...DELIVERIES,
      review('review'),
      delivery('newer', 'detailed_design', 'default-cr-4'),
    ];
    expect(await readDesignCorrectionEvidence(request(), ports(records))).toEqual({
      ok: true,
      deliveries: EXPECTED,
    });
  });

  it('reads every reviewer of the round, who must agree on what they were handed', async () => {
    const records = [...DELIVERIES, review('review'), review('second', 'plan_review_l3')];
    expect(
      await readDesignCorrectionEvidence(
        request({ reviewRecordIds: ['review', 'second'] }),
        ports(records),
      ),
    ).toEqual({ ok: true, deliveries: EXPECTED });
    const disagreeing = [
      ...DELIVERIES,
      review('review'),
      review('second', 'plan_review_l3', {
        upstream: [UPSTREAM[0], { level: 'detailed_design', recordId: 'newer' }],
      }),
      delivery('newer', 'detailed_design', 'default-cr-4'),
    ];
    expect(
      await readDesignCorrectionEvidence(
        request({ reviewRecordIds: ['review', 'second'] }),
        ports(disagreeing),
      ),
    ).toEqual({
      ok: false,
      reason: 'the round’s reviewers were handed different upstream deliveries',
    });
  });

  it('accepts a producer revise accepted under its gate as the reviewed delivery', async () => {
    const revise = delivery('plan-revise', 'release_planner', 'default-cr-7', 2);
    const records = [
      ...DELIVERIES,
      revise,
      review('review', 'plan_review_l2', {
        reviewed: { level: 'planner', recordId: 'plan-revise' },
      }),
    ];
    const result = await readDesignCorrectionEvidence(request(), ports(records));
    expect(result).toEqual({
      ok: true,
      deliveries: [
        ...EXPECTED.slice(0, 2),
        saved('plan-revise', 'release_planner', 'cr/default-cr-6'),
      ],
    });
  });

  it("carries the design gates' outstanding escapes on the upstream producers, never on the reviewed one", async () => {
    const designReview = record({
      id: 'design-review',
      activityType: 'design_review_l2',
      inputData: { stepKey: 'default-cr-3--design_review_l2/cycle-1' },
      outputData: {
        shape: 'structured',
        decision: 'approved',
        escapedFindings: [escapeOf('solution_architect', 'e1'), escapeOf('release_planner', 'e2')],
      },
    });
    const result = await readDesignCorrectionEvidence(
      request(),
      ports([...DELIVERIES, designReview, review('review')]),
    );
    expect(result).toMatchObject({ ok: true, deliveries: EXPECTED });
    expect(result.ok && result.escapes).toEqual([
      { reviewRecordId: 'design-review', entry: escapeOf('solution_architect', 'e1') },
    ]);
  });

  it.each([
    ['an unknown review id', [review('review')], ['missing'], 'review record missing is missing'],
    [
      'a review of another cycle',
      [review('review', 'plan_review_l2', { cycle: 1 })],
      ['review'],
      "does not belong to this gate's cycle 2",
    ],
    [
      'a panel member’s record',
      [review('review', 'plan_review_l2', { stepKey: 'default-cr-7--plan_review_l2~m1/cycle-2' })],
      ['review'],
      "does not belong to this gate's cycle 2",
    ],
    ['a record that is no reviewer of the gate', [], ['plan'], 'is no reviewer of this gate'],
    [
      'a reviewer handed no upstream by id (a legacy run)',
      [review('review', 'plan_review_l2', { upstream: undefined })],
      ['review'],
      'was handed no upstream by id',
    ],
    [
      'a reviewed delivery of another level',
      [
        review('review', 'plan_review_l2', {
          reviewed: { level: 'architect', recordId: 'design' },
        }),
      ],
      ['review'],
      'belongs to another level',
    ],
    [
      'a level handed twice',
      [review('review', 'plan_review_l2', { upstream: [UPSTREAM[0], UPSTREAM[0]] })],
      ['review'],
      'upstream level architect is handed twice',
    ],
    [
      'an upstream level the definition does not declare',
      [
        review('review', 'plan_review_l2', {
          upstream: [{ level: 'nowhere', recordId: 'design' }],
        }),
      ],
      ['review'],
      'upstream level nowhere has no frozen CR opening',
    ],
    ['no review id at all', [review('review')], [], 'names no review record'],
  ])('refuses %s', async (_case, reviews, reviewRecordIds, reason) => {
    const result = await readDesignCorrectionEvidence(
      request({ reviewRecordIds }),
      ports([...DELIVERIES, ...reviews]),
    );
    expect(result).toEqual({ ok: false, reason: expect.stringContaining(reason) });
  });

  it('refuses a handed delivery that is not the accepted owner’s (the exact read’s own checks)', async () => {
    const result = await readDesignCorrectionEvidence(
      request(),
      ports([...DELIVERIES.slice(1), review('review')]),
    );
    expect(result).toMatchObject({ ok: false });
  });

  it('refuses a foreign workflow hash and a definition frozen without the level fields', async () => {
    const records = [...DELIVERIES, review('review')];
    expect(
      await readDesignCorrectionEvidence(request({ definitionHash: 'foreign' }), ports(records)),
    ).toMatchObject({ ok: false });
    const frozen = definition();
    const legacy = {
      cr: { ...frozen.cr, steps: withoutLevels(frozen.cr.steps) },
      phase: { ...frozen.phase, steps: withoutLevels(frozen.phase.steps) },
    };
    expect(
      await readDesignCorrectionEvidence(
        request({ definitionHash: hashDefinitions(legacy) }),
        ports(records, legacy),
      ),
    ).toEqual({ ok: false, reason: 'design correction evidence has no frozen level gate' });
    expect(() =>
      reviewedIdentitiesOf(request(), { ...legacy, hash: hashDefinitions(legacy) }, records),
    ).toThrow('no frozen level gate');
  });

  it('preserves transport exceptions for retry', async () => {
    const failure = new Error('temporary database failure');
    const broken = ports([]);
    broken.activityRecords.listForChangeRequest = () => Promise.reject(failure);
    await expect(readDesignCorrectionEvidence(request(), broken)).rejects.toBe(failure);
  });
});
