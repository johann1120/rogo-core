// The CR page's one door to a level record's parts (`delivery.ts`, plan-review-on-the-shared-doer-
// reviewer-base 2.6), and the lib readers that go through it, each on a legacy record and on its
// delivery-layout twin (moved by the package's own `deliveryLayoutOf`, the inverse of
// `flattenDeliveryLayout`). The parts the captured records lack — a reviewer's carried confirms,
// a revise's out-of-bounds parts and plan entries, a panel's disposition, a prose developer's
// files — are built here; the captured records' answers are compared in
// `components/cr-detail/doerReviewerLayouts.spec.ts`.

import {
  DEVELOPER_DELIVERY,
  deliveryExtensionOf,
  deliveryLayoutOf,
  isDeliveryLayout,
} from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import { record } from '@/shared/lib/__fixtures__/snapshot';

import {
  contractPayloadOf,
  deliveredFileChangesOf,
  doerPartsOf,
  levelRecordOf,
  onlySubmitted,
  reviewPayloadOf,
  verdictPartsOf,
} from './delivery';
import { gateValidatorsFor } from './gateValidators';
import { type PanelRun, panelIsDoer, runDocuments, runVerdictOf } from './panel';
import { deriveGateVerdict, deriveRecordOutcomeDetail } from './recordOutcome';
import { carriedAnswersOf, carriedConfirmsOf, revisedPartsOf } from './reviseStamps';
import type { ActivityRecordRow, WorkflowStepRow } from './snapshotTypes';
import { deriveStepState } from './stepState';
import { deliveredValidationOf, readyCheckAnswersOf, validationRecordOf } from './validationRecord';

type Json = Record<string, unknown>;

// A legacy level record moved into the delivery layout, as its contract declares it.
function moved(output: Json): Json {
  const extension = deliveryExtensionOf(output['contractId']);
  return deliveryLayoutOf(output, { ...(extension !== undefined && { extension }) }).layout;
}

function row(outputData: Json | null, over: Partial<ActivityRecordRow> = {}): ActivityRecordRow {
  return record({ id: 'rec-1', activityType: 'solution_architect', outputData, ...over });
}

const LEDGER = {
  digest: '0123456789abcdef',
  obligations: [
    {
      id: 'rule.export#1',
      documentId: 'rule.export',
      n: 1,
      text: 'Streams rows.',
      level: 'must',
      evidence: 'none',
      digest: '01234567',
    },
  ],
};

// A revised design: its answers carried from its base, a part out of bounds, the plan entries it
// was handed, its validation record and its delivered view, degraded.
const revisedDesign: Json = {
  shape: 'structured',
  summary: 'Solution design (light): 1 component(s)',
  contractId: 'solution_design@1',
  payload: {
    depth: 'light',
    fixes: [{ part: 'component P1', entries: ['plan:P1:S1'], reason: 'Split the exporter.' }],
    readyCheck: [{ ref: 'rule.export#1', outcome: 'changed', proof: 'Split the exporter.' }],
  },
  documents: ['_rogo/cr/design.md'],
  documentConformance: [{ documentId: 'rule.export', status: 'holds', items: [{ n: 1 }] }],
  depth: 'light',
  oneWayDoor: false,
  proposedAreas: ['api'],
  unmappedComponents: 0,
  renderedDocuments: { 'design.md': '# Design' },
  outOfBounds: [
    { part: 'decision D2', entries: [], reason: 'Renamed.', reowes: ['rule.export#1'] },
  ],
  carriedAnswers: { from: 'rec-0', obligations: ['rule.export#1'] },
  obligationLedger: LEDGER,
  validation: { version: 1, judge: { rounds: 1, calls: 2, answers: [] } },
  validationRecord: {
    version: 1,
    judge: { rounds: [{ round: 1, calls: 2 }], results: [] },
    readyCheck: [],
  },
  degraded: true,
  reviseFailedList: [
    {
      source: 'plan',
      phaseId: 'P1',
      stepId: 'S1',
      deliveryRecordId: 'rec-0',
      reason: 'Split it.',
      files: [],
    },
  ],
  panel: {
    role: 'consolidator',
    memberRecordIds: ['m1'],
    disposition: [{ kind: 'finding', member: 'm1', itemId: 'f1', outcome: 'merged' }],
  },
  resolvedAt: '2026-01-02T00:00:00Z',
  resolvedByUserId: 'user-1',
  deliverablePreview: [{ path: '_rogo/cr/design.md', content: '# Design' }],
};

// A design review that rejected it: carried confirms, attestations, its failed list.
const rejectingReview: Json = {
  shape: 'structured',
  summary: 'Design review: revise',
  contractId: 'design_review@1',
  payload: { verdict: 'revise', comments: [{ kind: 'must_fix', comment: 'Split it.' }] },
  documents: [],
  documentConformance: [],
  upstreamConformance: [
    {
      documentId: 'rule.export',
      obligationId: 'rule.export#1',
      activityType: 'solution_architect',
      assessment: 'disputed',
    },
  ],
  claimsNotDelivered: [],
  decision: 'rejected',
  comments: 'Split it.',
  structuredVerdict: { verdict: 'revise', comments: [{ kind: 'must_fix', comment: 'Split it.' }] },
  attestedLedgers: { solution_architect: LEDGER.digest },
  carriedConfirms: [
    { producer: 'solution_architect', obligationId: 'rule.export#2', fromRecordId: 'r0', round: 1 },
  ],
  failedList: [],
  escapedFindings: [],
};

// A developer: its files in the payload (and the legacy copy), its areas and its assurance level.
const developer: Json = {
  shape: 'structured',
  summary: 'Developer: 1 file(s)',
  contractId: 'developer@1',
  payload: {
    fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['x'] }],
  },
  documents: [],
  fileChanges: [{ filePath: 'src/a.ts', operation: 'modify', isTest: false, summary: ['x'] }],
  deferredSpecs: [],
  touchedAreas: ['api'],
  assuranceLevel: 2,
};

describe('the delivery layout of the built records', () => {
  it('moves each into the layout the writer writes', () => {
    for (const output of [revisedDesign, rejectingReview, developer]) {
      const layout = moved(output);
      expect(isDeliveryLayout(layout)).toBe(true);
      expect(layout).not.toHaveProperty('documents');
      expect(layout).not.toHaveProperty('structuredVerdict');
    }
    expect(moved(revisedDesign)['run']).toMatchObject({ degraded: true });
    expect(moved(rejectingReview)['attestations']).toHaveProperty('carriedConfirms');
  });
});

// Each record in both layouts, the same reader on each.
const both = (output: Json, over: Partial<ActivityRecordRow> = {}) =>
  [
    ['legacy', row(output, over)],
    ['delivery', row(moved(output), over)],
  ] as const;

describe('the parts, read the same in both layouts', () => {
  for (const [layout, design] of both(revisedDesign)) {
    it(`a doer's parts (${layout})`, () => {
      const read = levelRecordOf(design);
      expect(read?.identity.side).toBe('doer');
      expect(read?.contractId).toBe('solution_design@1');
      expect(read?.summary).toBe('Solution design (light): 1 component(s)');
      expect(read?.run.degraded).toBe(true);
      expect(read?.delivered.documents).toEqual(['_rogo/cr/design.md']);
      expect(read?.delivered['renderedDocuments']).toEqual({ 'design.md': '# Design' });
      expect(read?.documentConformance).toEqual(revisedDesign['documentConformance']);
      expect(read?.forWorkflow.depth).toBe('light');
      expect(read?.record['deliverablePreview']).toEqual(revisedDesign['deliverablePreview']);
      const doer = doerPartsOf(design);
      expect(doer?.obligations.ledger).toEqual(LEDGER);
      expect(doer?.obligations.outOfBounds).toEqual(revisedDesign['outOfBounds']);
      expect(doer?.carriedAnswers).toEqual(revisedDesign['carriedAnswers']);
      expect(doer?.revise.failedList).toEqual(revisedDesign['reviseFailedList']);
      expect(contractPayloadOf(design)).toEqual(revisedDesign['payload']);
    });

    it(`the lib readers of a doer (${layout})`, () => {
      expect(carriedAnswersOf(design)).toEqual({ from: 'rec-0', obligations: ['rule.export#1'] });
      expect(revisedPartsOf(design)).toEqual({
        base: 'rec-0',
        parts: [
          {
            part: 'component P1',
            entries: ['plan:P1:S1'],
            reason: 'Split the exporter.',
            outOfBounds: null,
          },
          {
            part: 'decision D2',
            entries: [],
            reason: 'Renamed.',
            outOfBounds: { reowes: ['rule.export#1'] },
          },
        ],
      });
      expect(validationRecordOf(design)?.judge.rounds).toMatchObject([{ round: 1, calls: 2 }]);
      expect(deliveredValidationOf(design)?.judge).toMatchObject({ rounds: 1, calls: 2 });
      expect(readyCheckAnswersOf(design)).toHaveLength(1);
      expect(runDocuments(design)).toEqual(['_rogo/cr/design.md']);
      expect(deriveStepState(design, false)).toMatchObject({
        kind: 'done',
        receipt: { by: 'user-1', at: '2026-01-02T00:00:00Z' },
      });
    });
  }

  for (const [layout, review] of both(rejectingReview, { activityType: 'design_review_l2' })) {
    it(`a reviewer's parts and lib readers (${layout})`, () => {
      const verdict = verdictPartsOf(review);
      expect(levelRecordOf(review)?.identity.side).toBe('reviewer');
      expect(verdict?.decision).toBe('rejected');
      expect(verdict?.comments).toBe('Split it.');
      expect(verdict?.failedList).toEqual([]);
      expect(verdict?.attestations.attestedLedgers).toEqual({ solution_architect: LEDGER.digest });
      expect(verdict?.attestations.upstreamConformance).toEqual(
        rejectingReview['upstreamConformance'],
      );
      expect(reviewPayloadOf(review)).toEqual(rejectingReview['payload']);
      expect(carriedConfirmsOf(review)).toEqual(rejectingReview['carriedConfirms']);
      expect(deriveGateVerdict(review)).toBe('rejected');
      expect(runVerdictOf(review)).toBe('revise');
    });
  }

  for (const [layout, dev] of both(developer, { activityType: 'developer' })) {
    it(`a developer's parts (${layout})`, () => {
      expect(doerPartsOf(dev, DEVELOPER_DELIVERY)?.touchedAreas).toEqual(['api']);
      expect(levelRecordOf(dev)?.forWorkflow.assuranceLevel).toBe(2);
      expect(deliveredFileChangesOf(dev)).toEqual(developer['fileChanges']);
    });

    it(`the assurance level a gate's validators are read at (${layout})`, () => {
      const gate = {
        stepIndex: 3,
        kind: 'gate_cycle',
        config: {
          producerActivityType: 'developer',
          validatorActivityTypes: ['code_review_l1', 'code_review_l2'],
          validatorsByLevel: { '1': ['code_review_l1'], '2': ['code_review_l2'] },
        },
      } as unknown as WorkflowStepRow;
      expect(gateValidatorsFor(gate, [dev])).toEqual(['code_review_l2']);
    });
  }
});

describe('the payload chains the panels kept', () => {
  it('is the payload, else the accepted submit of a run never finalized; null for neither', () => {
    const draft = row({ shape: 'structured_draft', submitted: { depth: 'light' } });
    expect(contractPayloadOf(draft)).toEqual({ depth: 'light' });
    expect(onlySubmitted(draft)).toBe(true);
    expect(contractPayloadOf(row({ shape: 'structured_draft' }))).toBeNull();
    expect(contractPayloadOf(row(null))).toBeNull();
    for (const [, design] of both(revisedDesign)) expect(onlySubmitted(design)).toBe(false);
  });

  it("reads a legacy reviewer's verdict copy when it stored no payload", () => {
    const copyOnly = row({ shape: 'structured', structuredVerdict: { verdict: 'approve' } });
    expect(contractPayloadOf(copyOnly)).toBeNull();
    expect(reviewPayloadOf(copyOnly)).toEqual({ verdict: 'approve' });
  });

  it("shows a prose developer's own files, and none for a draft that only submitted", () => {
    const prose = row({ shape: 'code_change', fileChanges: [{ filePath: 'a.ts' }] });
    expect(deliveredFileChangesOf(prose)).toEqual([{ filePath: 'a.ts' }]);
    const draft = row({
      shape: 'structured_draft',
      submitted: { fileChanges: [{ filePath: 'a' }] },
    });
    expect(deliveredFileChangesOf(draft)).toBeUndefined();
  });

  it("reads the reconciler's projection and the human task, the record's own keys", () => {
    const invalid = row({ deliverable: { state: 'invalid', reasons: ['no tests'] } });
    expect(deriveRecordOutcomeDetail(invalid)).toMatchObject({
      outcome: 'delivered-invalid',
      reasons: ['no tests'],
    });
    const task = row({ shape: 'human_task', ticketId: 't1' }, { status: 'success' });
    expect(deriveRecordOutcomeDetail(task).outcome).toBe('waiting');
  });
});

// A panel run of members only, each delivering one output.
function run(outputs: Json[]): PanelRun {
  return {
    consolidator: null,
    members: outputs.map((outputData, i) => row(outputData, { id: `m${String(i + 1)}` })),
    disposition: [],
    overruledDisputes: [],
  };
}

describe("a panel's side, read off its runs' identity", () => {
  it("is a doer's when its runs are a doer's delivered work, in either layout", () => {
    expect(panelIsDoer(run([revisedDesign]))).toBe(true);
    expect(panelIsDoer(run([moved(revisedDesign)]))).toBe(true);
  });

  it("is a review's when any run is a reviewer's, in either layout", () => {
    expect(panelIsDoer(run([rejectingReview]))).toBe(false);
    expect(panelIsDoer(run([moved(rejectingReview)]))).toBe(false);
    expect(panelIsDoer(run([revisedDesign, moved(rejectingReview)]))).toBe(false);
  });

  it("is a review's while no run has delivered", () => {
    expect(panelIsDoer(run([{ shape: 'structured_draft', contractId: 'solution_design@1' }]))).toBe(
      false,
    );
  });
});
