// The doer/reviewer record's schemas and its pure reader (plan-review-on-the-shared-doer-reviewer-
// base 2.2, 2.3), on records written for the case. The real records — every level, both sides,
// prod's included — are read in `apps/api/test/unit/change-requests/doer-reviewer-delivery-reader
// .spec.ts`, against today's readers.

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  CODE_REVIEW_VERDICT,
  DESIGN_REVIEW_VERDICT,
  DESIGN_TRIAGE_STEP_OUTPUT,
  DEVELOPER_DELIVERY,
  defineDeliveryExtension,
  deliveryLayoutOf,
  deliverySideOf,
  doerDeliverySchema,
  flatLegacyView,
  inferLegacySide,
  isDeliveryLayout,
  parseDoerDelivery,
  parseReviewerVerdict,
  RELEASE_PLAN_DELIVERY,
  readDelivery,
  readDeliveryRunPart,
  readDoerDelivery,
  readReviewerVerdict,
  reviewerVerdictSchema,
  SOLUTION_DESIGN_DELIVERY,
  stepOutputSchema,
} from './delivery.js';

const anyPayload = z.record(z.string(), z.unknown());

const ledger = {
  digest: '0123456789abcdef',
  obligations: [
    {
      id: 'rule.a#1',
      documentId: 'rule.a',
      n: 1,
      text: 'Do it.',
      level: 'must',
      evidence: 'cite_file',
      digest: '01234567',
    },
  ],
};

// A legacy architect record, every key it can hold.
const legacyArchitect = {
  shape: 'structured',
  summary: 'Solution design (full)',
  contractId: 'solution_design@1',
  payload: { depth: 'full', components: [] },
  documents: ['design.md'],
  documentConformance: [{ documentId: 'rule.a', status: 'holds', verified: true }],
  depth: 'full',
  oneWayDoor: true,
  proposedAreas: ['pane'],
  unmappedComponents: 0,
  renderedDocuments: { 'design.md': '# Design' },
  size: { pages: 1, characters: 100, claims: 0 },
  obligationLedger: ledger,
  outOfBounds: [{ part: 'C1', entries: ['e1'], reason: 'why', reowes: [] }],
  carriedAnswers: { from: 'r0', obligations: ['rule.a#1'] },
  claimVerdicts: [],
  validation: { judge: {} },
  panel: { role: 'consolidator', disposition: [] },
  validationRecord: { version: 1 },
  degraded: false,
  reviseFailedList: [
    {
      source: 'plan',
      phaseId: 'p1',
      stepId: 's1',
      deliveryRecordId: 'r9',
      reason: 'r',
      files: [],
    },
  ],
  toolCalls: [],
};

const legacyReview = {
  shape: 'structured',
  summary: 'Approved',
  contractId: 'design_review@1',
  payload: { verdict: 'approve', closedRows: [] },
  documents: [],
  documentConformance: [],
  upstreamConformance: [
    { documentId: 'rule.a', activityType: 'solution_architect', assessment: 'confirmed' },
  ],
  claimsNotDelivered: [],
  decision: 'approved',
  comments: 'fine',
  structuredVerdict: { verdict: 'approve', closedRows: [] },
  attestedLedgers: { solution_architect: '0123456789abcdef' },
  failedList: [],
  escapedFindings: [],
};

describe('defineDeliveryExtension', () => {
  it.each([
    ['a base part', { parts: { payload: { schema: z.string() } } }],
    ['a record key', { parts: { submitted: { schema: z.string() } } }],
    ['the envelope', { parts: { contractId: { schema: z.string() } } }],
    [
      'a legacy key a part already reads',
      { parts: { a: { schema: z.string(), legacyKey: 'documents' } } },
    ],
    ['a base delivered field', { delivered: { documents: z.string() } }],
    ["a base part's legacy key", { parts: { depth: { schema: z.string() } } }],
  ] as const)('refuses a name that takes %s', (_label, extension: object) => {
    expect(() =>
      defineDeliveryExtension({ contractIds: ['x@1'], side: 'doer', ...extension }),
    ).toThrow(/delivery extension/);
  });

  it('refuses two parts reading one legacy key', () => {
    expect(() =>
      defineDeliveryExtension({
        contractIds: ['x@1'],
        side: 'reviewer',
        parts: {
          a: { schema: z.string(), legacyKey: 'old' },
          b: { schema: z.string(), legacyKey: 'old' },
        },
      }),
    ).toThrow(/reads a legacy key already read/);
  });
});

describe('the side of a record', () => {
  it.each([
    ['a verdict copy', { structuredVerdict: {} }, 'reviewer'],
    ['a verdict', { decision: 'rejected' }, 'reviewer'],
    ['attestation rows', { upstreamConformance: [] }, 'reviewer'],
    ['attested digests', { attestedLedgers: {} }, 'reviewer'],
    ['a failed list', { failedList: [] }, 'reviewer'],
    ["a person's verdict", { shape: 'human_verdict', outcome: 'approved' }, 'reviewer'],
    ['the prose developer', { shape: 'code_change', decision: 'approved' }, 'doer'],
    ['a payload alone', { payload: {} }, 'doer'],
    ['nothing', null, 'doer'],
  ] as const)('is told from %s', (_label, output, side) => {
    expect(inferLegacySide(output)).toBe(side);
  });

  it("is the delivery layout's own, else the declaration's", () => {
    expect(deliverySideOf({ identity: { side: 'reviewer' } }, 'doer')).toBe('reviewer');
    expect(deliverySideOf({ decision: 'approved' }, 'doer')).toBe('doer');
    expect(isDeliveryLayout({ identity: { side: 'x' } })).toBe(false);
  });
});

describe('deliveryLayoutOf a legacy record', () => {
  it("moves every doer key into its part, the pair's into its own", () => {
    const { layout, legacy, problems } = deliveryLayoutOf(legacyArchitect, {
      side: 'doer',
      extension: SOLUTION_DESIGN_DELIVERY,
    });
    expect(legacy).toBe(true);
    expect(problems).toEqual([]);
    expect(layout).toEqual({
      shape: 'structured',
      summary: 'Solution design (full)',
      contractId: 'solution_design@1',
      identity: { side: 'doer' },
      payload: legacyArchitect.payload,
      obligations: { ledger, outOfBounds: legacyArchitect.outOfBounds },
      documentConformance: legacyArchitect.documentConformance,
      carriedAnswers: legacyArchitect.carriedAnswers,
      claims: [],
      delivered: {
        documents: ['design.md'],
        renderedDocuments: legacyArchitect.renderedDocuments,
        size: legacyArchitect.size,
      },
      forWorkflow: { oneWayDoor: true, depth: 'full' },
      run: {
        degraded: false,
        panel: legacyArchitect.panel,
        validation: legacyArchitect.validation,
        validationRecord: legacyArchitect.validationRecord,
      },
      revise: { failedList: legacyArchitect.reviseFailedList },
      proposedAreas: ['pane'],
      unmappedComponents: 0,
      toolCalls: [],
    });
    expect(parseDoerDelivery(legacyArchitect, { payload: anyPayload }).success).toBe(true);
  });

  it('moves every reviewer key into its part; the verdict copy goes', () => {
    const { layout, problems } = deliveryLayoutOf(legacyReview, {
      side: 'reviewer',
      extension: DESIGN_REVIEW_VERDICT,
    });
    expect(problems).toEqual([]);
    expect(layout).toEqual({
      shape: 'structured',
      summary: 'Approved',
      contractId: 'design_review@1',
      identity: { side: 'reviewer' },
      payload: legacyReview.payload,
      decision: 'approved',
      comments: 'fine',
      documentConformance: [],
      attestations: {
        upstreamConformance: legacyReview.upstreamConformance,
        attestedLedgers: legacyReview.attestedLedgers,
        claimsNotDelivered: [],
      },
      failedList: [],
      delivered: { documents: [] },
      escapes: [],
    });
    expect(parseReviewerVerdict(legacyReview, { payload: anyPayload }).success).toBe(true);
  });

  it("counts the planner's phases for the workflow, and keeps the specs its own", () => {
    const plan = {
      shape: 'structured',
      summary: 'Plan',
      contractId: 'release_plan@1',
      payload: {},
      documents: [],
      phases: [
        { name: 'P1', description: 'd' },
        { name: 'P2', description: 'd' },
      ],
      uncoveredRequirementIds: [],
      toldParameters: { detailedDesign: true },
    };
    const read = readDoerDelivery(plan);
    expect(read.forWorkflow).toEqual({
      plannerPhaseCount: 2,
      toldParameters: { detailedDesign: true },
    });
    expect(read['phases']).toEqual(plan.phases);
    expect(
      flatLegacyView(deliveryLayoutOf(plan, { extension: RELEASE_PLAN_DELIVERY }).layout),
    ).toEqual(plan);
  });

  it("reads the prose developer's record: its file changes are the payload", () => {
    const prose = {
      shape: 'code_change',
      summary: 'Changed two files',
      fileChanges: [{ filePath: 'a.ts', operation: 'modify', isTest: false, summary: 'x' }],
      touchedAreas: ['pane'],
      assuranceLevel: 2,
    };
    const read = readDoerDelivery(prose);
    expect(read.payload).toEqual({ fileChanges: prose.fileChanges });
    expect(read['touchedAreas']).toEqual(['pane']);
    expect(read.forWorkflow).toEqual({ assuranceLevel: 2 });
    expect(read.read.problems).toEqual([]);
    expect(read.read.payloads.stored).toBeNull();
  });

  it("reads a person's verdict: the record's keys, typed, and no agent verdict", () => {
    const person = {
      shape: 'human_verdict',
      summary: 'Approved by a person',
      ticketId: 't1',
      outcome: 'approved',
      comments: 'ok',
      resolvedAt: '2026-11-08T00:00:00.000Z',
      resolvedByUserId: null,
    };
    const read = readReviewerVerdict(person);
    expect(read.person).toEqual({
      outcome: 'approved',
      comments: 'ok',
      resolvedAt: '2026-11-08T00:00:00.000Z',
      resolvedByUserId: null,
      ticketId: 't1',
    });
    expect(read.decision).toBeNull();
    expect(read.comments).toBe('ok');
    expect(read.record).toEqual({
      ticketId: 't1',
      outcome: 'approved',
      resolvedAt: '2026-11-08T00:00:00.000Z',
      resolvedByUserId: null,
    });
    expect(read.read.problems).toEqual([]);
  });

  it("reads a human task's placeholder and a draft: their keys stay the record's", () => {
    const task = {
      shape: 'human_task',
      summary: 'Waiting',
      ticketId: 't',
      waitingFor: 'p',
      prompt: null,
    };
    const doer = readDoerDelivery(task);
    expect(doer.payload).toEqual({});
    expect(doer.record).toEqual({ ticketId: 't', waitingFor: 'p', prompt: null });
    expect(doer.read.problems).toEqual([]);
    const draft = {
      shape: 'structured_draft',
      contractId: 'developer@1',
      toolCalls: [],
      findings: [],
      rejections: [],
      submitted: { fileChanges: [] },
    };
    const read = readDoerDelivery(draft);
    expect(read.payload).toEqual({ fileChanges: [] });
    expect(read.record['submitted']).toEqual({ fileChanges: [] });
    expect(read.read.problems).toEqual([]);
    expect(parseDoerDelivery(draft, { payload: anyPayload }).success).toBe(true);
  });

  it('keeps and names a key that is no part, and a copy that says otherwise than the payload', () => {
    const odd = {
      shape: 'structured',
      summary: 's',
      contractId: 'developer@1',
      payload: { fileChanges: [] },
      documents: [],
      fileChanges: [{ filePath: 'other.ts' }],
      surprise: 1,
    };
    const { layout, problems } = deliveryLayoutOf(odd, { extension: DEVELOPER_DELIVERY });
    expect(problems.map((problem) => problem.part)).toEqual(['payload', 'surprise']);
    expect(layout['surprise']).toBe(1);
    expect(parseDoerDelivery(odd, { payload: anyPayload }).success).toBe(false);
    expect(readDoerDelivery(odd).read.problems).toHaveLength(2);
  });

  it('returns a delivery-layout record as it is', () => {
    const record = { identity: { side: 'doer' }, payload: {}, delivered: { documents: [] } };
    expect(deliveryLayoutOf(record).layout).toBe(record);
    expect(deliveryLayoutOf(record).legacy).toBe(false);
  });
});

describe('the payload, and each legacy chain by name', () => {
  it('agrees on a record with a payload', () => {
    const read = readReviewerVerdict(legacyReview);
    expect(read.payload).toEqual(legacyReview.payload);
    expect(read.read.payloads).toEqual({
      stored: legacyReview.payload,
      submittedFirst: legacyReview.payload,
      verdictFirst: legacyReview.structuredVerdict,
      verdictOnly: legacyReview.structuredVerdict,
    });
  });

  it('keeps both answers where the chains disagree: no payload, a verdict copy and a draft', () => {
    const hosted = {
      shape: 'structured_draft',
      contractId: 'plan_review@1',
      structuredVerdict: { verdict: 'approve' },
      submitted: { verdict: 'revise' },
    };
    const read = readReviewerVerdict(hosted);
    // The run audit's chain: payload ?? structuredVerdict ?? submitted.
    expect(read.payload).toEqual({ verdict: 'approve' });
    expect(read.read.payloads).toEqual({
      stored: null,
      // The web's: payload ?? submitted ?? structuredVerdict.
      submittedFirst: { verdict: 'revise' },
      verdictFirst: { verdict: 'approve' },
      verdictOnly: { verdict: 'approve' },
    });
  });

  it("reads a doer's payload as `priorPayload` does: payload ?? submitted ?? {}", () => {
    expect(readDoerDelivery({ payload: null, submitted: { a: 1 } }).payload).toEqual({ a: 1 });
    expect(readDoerDelivery({}).payload).toEqual({});
  });
});

describe("the doer's ledger", () => {
  it('is parsed where it parses, and kept as stored either way', () => {
    const loose = {
      digest: 'list-1',
      obligations: [{ id: 'rule.a#1', documentId: 'rule.a', n: 1, level: 'must' }],
    };
    const read = readDoerDelivery({ payload: {}, obligationLedger: loose });
    expect(read.obligations.ledger).toBeNull();
    expect(read.obligations.storedLedger).toBe(loose);
    expect(read.read.problems.map((problem) => problem.part)).toEqual(['obligations']);
    const strict = readDoerDelivery({ payload: {}, obligationLedger: ledger });
    expect(strict.obligations.ledger).toBe(ledger);
    expect(strict.obligations.storedLedger).toBe(ledger);
    expect(readDoerDelivery({}).obligations.storedLedger).toBeNull();
  });
});

describe('an absent part reads as empty', () => {
  it('on a doer', () => {
    const read = readDoerDelivery(null);
    expect(read).toMatchObject({
      shape: null,
      payload: {},
      upstream: [],
      obligations: { ledger: null, storedLedger: null, outOfBounds: [] },
      documentConformance: [],
      carriedAnswers: null,
      claims: [],
      checks: [],
      delivered: { documents: [], deliveredTree: null, payloadDigest: null },
      forWorkflow: {},
      run: {},
      revise: { failedList: [] },
      person: null,
    });
    expect(read.read.documentConformanceSource).toBe('none');
  });

  it('on a reviewer, the failed lists apart: none is null, a stamped empty one is []', () => {
    const read = readReviewerVerdict({ shape: 'structured', decision: 'approved' });
    expect(read.failedList).toBeNull();
    expect(read.gateFailedList).toBeNull();
    expect(read.reviewed).toBeNull();
    expect(read.attestations).toEqual({
      upstreamConformance: [],
      attestedLedgers: {},
      claimsNotDelivered: [],
      carriedConfirms: [],
    });
    expect(readReviewerVerdict({ decision: 'approved', failedList: [] }).failedList).toEqual([]);
  });

  it("reads the payload's own rows where none were stamped", () => {
    const rows = [{ documentId: 'rule.a', status: 'holds' }];
    const read = readDoerDelivery({ payload: { documentConformance: rows } });
    expect(read.documentConformance).toEqual(rows);
    expect(read.read.documentConformanceSource).toBe('payload');
    const review = readReviewerVerdict({
      decision: 'approved',
      payload: { upstreamConformance: rows },
    });
    expect(review.attestations.upstreamConformance).toEqual(rows);
    expect(review.read.upstreamConformanceSource).toBe('payload');
  });

  it('gives an extension part its declared empty, else null', () => {
    const read = readReviewerVerdict({ contractId: 'code_review@1', decision: 'approved' });
    expect(read['evidence']).toEqual([]);
    expect(read['droppedFindingCount']).toBeNull();
  });
});

describe('the identity', () => {
  it("is the stored one, the row's facts filling what it does not state", () => {
    const read = readDoerDelivery(
      {
        contractId: 'developer@1',
        identity: { side: 'doer', cycle: 2 },
        payload: {},
        delivered: { documents: [] },
      },
      { identity: { recordId: 'r1', cycle: 9, phaseId: 'p1' } },
    );
    expect(read.identity).toEqual({
      side: 'doer',
      contractId: 'developer@1',
      recordId: 'r1',
      levelId: null,
      activityType: null,
      stepKey: null,
      phaseId: 'p1',
      cycle: 2,
    });
  });

  it('names a record read as the other side', () => {
    const read = readDoerDelivery({
      identity: { side: 'reviewer' },
      payload: {},
      delivered: { documents: [] },
    });
    expect(read.read.problems.map((problem) => problem.part)).toContain('identity');
    expect(readDelivery({ identity: { side: 'reviewer' } }).side).toBe('reviewer');
  });
});

// plan-review-on-the-shared-doer-reviewer-base 3.3: the writer's payload fingerprint.
describe('a doer’s payload fingerprint', () => {
  it('reads the saved one off a delivery-layout record, none off a legacy one', () => {
    const saved = {
      shape: 'structured',
      contractId: 'developer@1',
      identity: { side: 'doer' },
      payload: { fileChanges: [] },
      delivered: { documents: ['a.md'], payloadDigest: 'f1' },
    };
    expect(readDoerDelivery(saved).delivered.payloadDigest).toBe('f1');
    expect(readDoerDelivery(saved).read.problems).toEqual([]);
    const legacy = { shape: 'structured', contractId: 'developer@1', payload: {}, documents: [] };
    expect(readDoerDelivery(legacy).delivered.payloadDigest).toBeNull();
  });

  it('is the delivery layout’s alone: the flat view leaves it out', () => {
    const flat = flatLegacyView({
      shape: 'structured',
      contractId: 'developer@1',
      identity: { side: 'doer' },
      payload: { fileChanges: [] },
      delivered: { documents: ['a.md'], payloadDigest: 'f1' },
    });
    expect(flat).not.toHaveProperty('payloadDigest');
    expect(flat['documents']).toEqual(['a.md']);
  });
});

describe('the run part alone', () => {
  const continuation = { phase: 'active', ordinal: 1 };
  it('is a whole read’s `run`, in either layout and on either side', () => {
    const legacyDoer = {
      shape: 'structured',
      contractId: 'developer@1',
      payload: {},
      documents: [],
      degraded: false,
      budgetContinuation: continuation,
    };
    const movedDoer = {
      shape: 'structured',
      contractId: 'developer@1',
      identity: { side: 'doer' },
      payload: {},
      delivered: { documents: [] },
      run: { degraded: false, budgetContinuation: continuation },
    };
    const legacyReviewer = {
      shape: 'structured',
      contractId: 'code_review@1',
      payload: {},
      decision: 'approved',
      comments: '',
      validation: { judge: 'ok' },
    };
    expect(readDeliveryRunPart(legacyDoer)).toEqual(readDoerDelivery(legacyDoer).run);
    expect(readDeliveryRunPart(legacyDoer).budgetContinuation).toEqual(continuation);
    expect(readDeliveryRunPart(movedDoer)).toEqual(readDoerDelivery(movedDoer).run);
    expect(readDeliveryRunPart(movedDoer).budgetContinuation).toEqual(continuation);
    expect(readDeliveryRunPart(legacyReviewer)).toEqual(readReviewerVerdict(legacyReviewer).run);
    expect(readDeliveryRunPart(legacyReviewer).validation).toEqual({ judge: 'ok' });
  });

  it('is empty on a record with no run state, and on a value that is no record', () => {
    expect(readDeliveryRunPart({ shape: 'structured', payload: {} })).toEqual({});
    expect(readDeliveryRunPart(null)).toEqual({});
  });
});

describe('the record schemas', () => {
  const record = {
    shape: 'structured',
    summary: 's',
    contractId: 'developer@1',
    identity: { side: 'doer' },
    payload: { fileChanges: [] },
    delivered: { documents: [], deliveredTree: 'abc' },
    touchedAreas: ['pane'],
  };

  it('take a delivery-layout record with its extension parts', () => {
    expect(doerDeliverySchema(anyPayload, DEVELOPER_DELIVERY).safeParse(record).success).toBe(true);
  });

  it('refuse a loose key, an undeclared extension part, and the other side', () => {
    const schema = doerDeliverySchema(anyPayload, DEVELOPER_DELIVERY);
    expect(schema.safeParse({ ...record, oneWayDoor: true }).success).toBe(false);
    expect(schema.safeParse({ ...record, proposedAreas: [] }).success).toBe(false);
    expect(schema.safeParse({ ...record, identity: { side: 'reviewer' } }).success).toBe(false);
    expect(schema.safeParse({ ...record, delivered: { documents: [], extra: 1 } }).success).toBe(
      false,
    );
    expect(() => doerDeliverySchema(anyPayload, CODE_REVIEW_VERDICT)).toThrow(
      /a reviewer extension/,
    );
  });

  it("hold the payload to the contract's schema", () => {
    const strict = doerDeliverySchema(
      z.strictObject({ fileChanges: z.array(z.unknown()) }),
      DEVELOPER_DELIVERY,
    );
    expect(strict.safeParse(record).success).toBe(true);
    expect(strict.safeParse({ ...record, payload: { other: 1 } }).success).toBe(false);
  });

  it("take a reviewer's verdict, and refuse a verdict that is none", () => {
    const verdict = {
      shape: 'structured',
      summary: 's',
      contractId: 'code_review@1',
      identity: { side: 'reviewer' },
      payload: {},
      decision: 'approved',
      comments: 'c',
      delivered: { documents: [] },
      evidence: [{ file: 'a.ts', claim: ['x'] }],
      droppedFindingCount: 0,
    };
    const schema = reviewerVerdictSchema(anyPayload, CODE_REVIEW_VERDICT);
    expect(schema.safeParse(verdict).success).toBe(true);
    expect(schema.safeParse({ ...verdict, decision: 'maybe' }).success).toBe(false);
    expect(schema.safeParse({ ...verdict, structuredVerdict: {} }).success).toBe(false);
  });
});

describe('stepOutputSchema', () => {
  const triage = {
    shape: 'structured',
    summary: 'Design triage',
    contractId: 'design_triage@1',
    payload: {},
    documents: [],
    degraded: false,
    depth: 'full',
    rigorFloor: null,
    oneWayDoor: false,
    assuranceLevel: 2,
    assuranceLevelPinned: false,
  };

  it('types every hoisted field of a non-level step', () => {
    const schema = stepOutputSchema(anyPayload, DESIGN_TRIAGE_STEP_OUTPUT);
    expect(schema.safeParse(triage).success).toBe(true);
    expect(schema.safeParse({ ...triage, assuranceLevel: 4 }).success).toBe(false);
    expect(schema.safeParse({ ...triage, routing: {} }).success).toBe(false);
    expect(schema.safeParse({ ...triage, contractId: 'planning_triage@1' }).success).toBe(false);
  });
});

describe('flatLegacyView', () => {
  it("writes a delivery-layout record's keys in its contract's order, the new parts left out", () => {
    const record = {
      shape: 'structured',
      summary: 's',
      contractId: 'release_plan@1',
      identity: { side: 'doer', recordId: 'r1' },
      upstream: [{ level: 'architect', recordId: 'r0' }],
      payload: { phases: [] },
      documentConformance: [],
      delivered: { documents: [] },
      forWorkflow: { plannerPhaseCount: 1, toldParameters: { detailedDesign: true } },
      run: { degraded: false },
      phases: [{ name: 'P1', description: 'd' }],
      uncoveredRequirementIds: [],
      submitted: { phases: [] },
    };
    const flat = flatLegacyView(record);
    expect(Object.keys(flat)).toEqual([
      'shape',
      'summary',
      'contractId',
      'payload',
      'documents',
      'documentConformance',
      'phases',
      'uncoveredRequirementIds',
      'toldParameters',
      'degraded',
      'submitted',
    ]);
  });

  it('returns a legacy record itself', () => {
    expect(flatLegacyView(legacyReview)).toBe(legacyReview);
  });
});
