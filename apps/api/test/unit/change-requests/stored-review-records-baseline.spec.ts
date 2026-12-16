// The stored-review-records baseline (_plans/obligation-list-review-and-scoped-revision.md, step
// 0.1). Taken before any of the plan's changes, so each later phase can tell the diffs it meant
// from the ones it did not: a phase lists its intended diffs (0.3), and any other change here is a
// bug. Change an expectation only on purpose, with the reason written in the phase that does it.
//
// A design or plan review stored before Phase 1 may hold `question` and `suggestion` comments and
// a `questions[]` list. Phase 1 narrowed the SUBMIT side (1.2); the records already written keep
// reading. Every assertion in (a)–(c) goes through a STORED-record path — the contract's
// `storedSchema ?? schema`, the review protocol's history lookup (`protocolContractLookup`), the
// ledger's `attestsObligations` readers — and every stored kind still reads.
//
// Phase 1's intended diffs here (1.2): a finding carries its comment `kind`; the ledger's readers
// are the protocol's findings (anchor, text, kind, toHold — what a send-back's dispute is joined
// to); plan review declares `storedSchema`, so a comment stored as one string now reads; and (d)
// pins the narrowed submit.
//
//   (a) a design review with every comment kind and `questions[]`: read, its findings blocking on
//       `must_fix` alone, each with its kind, its questions as stored
//   (b) the same for a plan review — read through its `storedSchema` (since Phase 1)
//   (c) what the lookup does with a record it cannot read, an unknown contract, a contract with no
//       protocol
//   (d) an agent's submit: a `question` refused by the schema, an in-scope `suggestion` and a
//       `questions[]` entry by the review protocol's rule; an out-of-scope `suggestion` allowed
//
// Held elsewhere and part of this baseline: stored-facts.spec.ts (string comments and summaries
// read as one-entry lists), code-review-stored-legacy.spec.ts (`split_required` and `changedLoc`),
// review-protocol/contracts.spec.ts (payloads stored before the protocol fields) and
// attestation-rule.spec.ts (`producersOf`, stored attestations).

import { storedPlanReviewSchema } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import type { ReviewProtocolGateContext } from '../../../src/change-requests/core/review-protocol/adapter.js';
import { protocolGateFindings } from '../../../src/change-requests/core/review-protocol/rule.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { getStructuredContract } from '../../../src/change-requests/core/structured-contract/registry.js';
import {
  type ConvergenceRound,
  doerReviewerConvergenceOf,
  doerReviewerFailedListsOf,
  doerReviewerProtocolOf,
} from '../../fixtures/behaviour-baseline/doer-reviewer/pins.js';
import {
  capturedCr,
  capturedCrs,
  capturedRecord,
} from '../../fixtures/behaviour-baseline/doer-reviewer/records.js';
import { pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

type Json = Record<string, unknown>;

beforeAll(() => {
  registerActivityContracts();
});

const QUESTIONS = [
  { id: 'q1', text: 'Which key makes the retry idempotent?' },
  { id: 'q2', text: 'Is the export read during the migration?', obligationIds: ['rule.server#1'] },
];

const STORED_DESIGN_REVIEW: Json = {
  verdict: 'revise',
  revisionId: 2,
  comments: [
    {
      id: 'c1',
      doc: 'design/design.md',
      sectionId: 'design#approach',
      comment: ['The retry writes twice.'],
      kind: 'must_fix',
      toHold: 'Key the retry on the request id.',
    },
    {
      id: 'c2',
      doc: 'design/design.md',
      sectionId: 'design#data-model',
      comment: ['Which table owns the key?'],
      kind: 'question',
    },
    {
      id: 'c3',
      doc: 'design/design.md',
      sectionId: 'design#rollout',
      comment: ['A feature flag would make the rollback cheaper.'],
      kind: 'suggestion',
      outOfScope: true,
    },
  ],
  questions: QUESTIONS,
};

const STORED_PLAN_REVIEW: Json = {
  verdict: 'revise',
  comments: [
    { id: 'c1', phaseId: 'P2', comment: ['P2 cannot ship alone.'], kind: 'must_fix' },
    {
      id: 'c2',
      phaseId: 'P1',
      stepId: 'S2',
      comment: ['Does S2 need the flag?'],
      kind: 'question',
    },
    { id: 'c3', comment: ['Name the phases by what they deliver.'], kind: 'suggestion' },
  ],
  questions: QUESTIONS,
};

// The record's payload as the review protocol's history reads it, or null when it reads nothing.
function readByLookup(contractId: string, payload: unknown): unknown {
  const lookup = protocolContractLookup(contractId);
  if (lookup === null) throw new Error(`${contractId} has no protocol`);
  return lookup.readPayload(payload);
}

function reviewerOf(contractId: string) {
  const adapter = protocolContractLookup(contractId)?.reviewProtocol;
  if (adapter?.side !== 'reviewer') throw new Error(`${contractId} is no reviewer`);
  return adapter;
}

function ledgerOf(contractId: string) {
  const attests = getStructuredContract(contractId).attestsObligations;
  if (attests === undefined) throw new Error(`${contractId} attests nothing`);
  return attests;
}

describe('(a) a stored design review with every comment kind and questions[]', () => {
  it('reads through the stored schema and the protocol lookup alike', () => {
    const contract = getStructuredContract('design_review@1');
    expect(contract.storedSchema).toBeDefined();
    const stored = (contract.storedSchema ?? contract.schema).safeParse(STORED_DESIGN_REVIEW);
    expect(stored.success).toBe(true);
    expect(readByLookup('design_review@1', STORED_DESIGN_REVIEW)).toEqual(stored.data);
  });

  it('its findings: anchored by section, blocking on must_fix alone, protocol fields kept', () => {
    const read = readByLookup('design_review@1', STORED_DESIGN_REVIEW);
    expect(reviewerOf('design_review@1').findingsOf(read)).toEqual([
      {
        id: 'c1',
        anchor: 'design#approach',
        text: 'The retry writes twice.',
        blocking: true,
        kind: 'must_fix',
        toHold: 'Key the retry on the request id.',
      },
      {
        id: 'c2',
        anchor: 'design#data-model',
        text: 'Which table owns the key?',
        blocking: false,
        kind: 'question',
      },
      {
        id: 'c3',
        anchor: 'design#rollout',
        text: 'A feature flag would make the rollback cheaper.',
        blocking: false,
        kind: 'suggestion',
        outOfScope: true,
      },
    ]);
  });

  // Phase 5's intended diff (5.4): the adapter reads no `closes` any more — the review threads
  // went; a stored verdict's closes still parse, kept on the payload (`review-protocol/
  // contracts.spec.ts`).
  it('its questions as stored, and no closes', () => {
    const read = readByLookup('design_review@1', STORED_DESIGN_REVIEW);
    expect(reviewerOf('design_review@1').questionsOf(read)).toEqual(QUESTIONS);
    expect((read as { closes?: unknown }).closes).toBeUndefined();
  });

  it("the ledger's readers: the protocol's findings, blocking on must_fix alone, the verdict as stored", () => {
    const read = readByLookup('design_review@1', STORED_DESIGN_REVIEW);
    const ledger = ledgerOf('design_review@1');
    expect(ledger.findingsOf(read as never)).toEqual(
      reviewerOf('design_review@1').findingsOf(read),
    );
    expect(
      ledger.findingsOf(read as never).map((f) => [f.id, f.blocking, f.anchor, f.toHold]),
    ).toEqual([
      ['c1', true, 'design#approach', 'Key the retry on the request id.'],
      ['c2', false, 'design#data-model', undefined],
      ['c3', false, 'design#rollout', undefined],
    ]);
    expect(ledger.verdictOf(read as never)).toBe('revise');
  });

  it('a question stored as one string reads as a one-entry list', () => {
    const read = readByLookup('design_review@1', {
      verdict: 'revise',
      revisionId: 1,
      comments: [
        {
          id: 'c1',
          doc: 'design/design.md',
          sectionId: 'design#approach',
          comment: 'Which key makes the retry idempotent?',
          kind: 'question',
        },
      ],
    });
    expect(reviewerOf('design_review@1').findingsOf(read)).toEqual([
      {
        id: 'c1',
        anchor: 'design#approach',
        text: 'Which key makes the retry idempotent?',
        blocking: false,
        kind: 'question',
      },
    ]);
  });
});

describe('(b) a stored plan review with every comment kind and questions[]', () => {
  it('declares storedSchema (Phase 1): the lookup reads it through the stored schema', () => {
    const contract = getStructuredContract('plan_review@1');
    expect(contract.storedSchema).toBe(storedPlanReviewSchema);
    const read = readByLookup('plan_review@1', STORED_PLAN_REVIEW);
    expect(read).toEqual(storedPlanReviewSchema.parse(STORED_PLAN_REVIEW));
  });

  it('its findings: anchored by phase, step or none, blocking on must_fix alone', () => {
    const read = readByLookup('plan_review@1', STORED_PLAN_REVIEW);
    expect(reviewerOf('plan_review@1').findingsOf(read)).toEqual([
      { id: 'c1', anchor: 'P2', text: 'P2 cannot ship alone.', blocking: true, kind: 'must_fix' },
      {
        id: 'c2',
        anchor: 'P1.S2',
        text: 'Does S2 need the flag?',
        blocking: false,
        kind: 'question',
      },
      {
        id: 'c3',
        anchor: null,
        text: 'Name the phases by what they deliver.',
        blocking: false,
        kind: 'suggestion',
      },
    ]);
    expect(reviewerOf('plan_review@1').questionsOf(read)).toEqual(QUESTIONS);
  });

  it("the ledger's readers: the protocol's findings, blocking on must_fix alone, the verdict as stored", () => {
    const read = readByLookup('plan_review@1', STORED_PLAN_REVIEW);
    const ledger = ledgerOf('plan_review@1');
    expect(ledger.findingsOf(read as never)).toEqual(reviewerOf('plan_review@1').findingsOf(read));
    expect(ledger.findingsOf(read as never).map((f) => [f.id, f.blocking, f.anchor])).toEqual([
      ['c1', true, 'P2'],
      ['c2', false, 'P1.S2'],
      ['c3', false, null],
    ]);
    expect(ledger.verdictOf(read as never)).toBe('revise');
  });

  it('a plan review comment stored as one string reads as a one-entry list (Phase 1)', () => {
    const read = readByLookup('plan_review@1', {
      verdict: 'revise',
      comments: [{ id: 'c1', phaseId: 'P1', comment: 'P1 cannot ship alone.', kind: 'question' }],
    });
    expect(reviewerOf('plan_review@1').findingsOf(read)).toEqual([
      { id: 'c1', anchor: 'P1', text: 'P1 cannot ship alone.', blocking: false, kind: 'question' },
    ]);
  });
});

describe('(c) what the lookup does with what it cannot read', () => {
  it('a payload its schema refuses reads as null, never a throw', () => {
    expect(readByLookup('design_review@1', { verdict: 'maybe', comments: [] })).toBeNull();
    expect(readByLookup('design_review@1', null)).toBeNull();
  });

  it('a contract that is not registered, or declares no protocol, has no lookup', () => {
    expect(protocolContractLookup('no_such_contract@1')).toBeNull();
    expect(protocolContractLookup('design_triage@1')).toBeNull();
  });

  it('every review contract a gate reads declares a protocol and a stored-record reader', () => {
    const readers = ['design_review@1', 'plan_review@1', 'code_review@1', 'cr_review@1'].map(
      (id) => {
        const contract = getStructuredContract(id);
        return {
          id,
          side: protocolContractLookup(id)?.reviewProtocol.side,
          storedSchema: contract.storedSchema !== undefined,
        };
      },
    );
    expect(readers).toEqual([
      { id: 'design_review@1', side: 'reviewer', storedSchema: true },
      { id: 'plan_review@1', side: 'reviewer', storedSchema: true },
      { id: 'code_review@1', side: 'reviewer', storedSchema: true },
      { id: 'cr_review@1', side: 'reviewer', storedSchema: true },
    ]);
  });
});

// What an agent reviewer's submit is held to — the protocol context of a run outside a cycling gate.
const AGENT: ReviewProtocolGateContext = {
  submittedBy: 'agent',
  run: { activityType: 'design_review_l1', memberKey: null },
  round: 1,
};

// The protocol rule's codes on a payload the stored schema reads, for `submittedBy`.
function protocolCodes(
  contractId: string,
  payload: Json,
  submittedBy: ReviewProtocolGateContext['submittedBy'] = 'agent',
): string[] {
  const contract = getStructuredContract(contractId);
  const read = (contract.storedSchema ?? contract.schema).parse(payload);
  return protocolGateFindings(contract.reviewProtocol, read, {
    reviewProtocol: { ...AGENT, submittedBy },
  }).map((finding) => finding.code);
}

// A stored review with only its out-of-scope suggestion left, no question and no questions[].
function withoutAsks(payload: Json, keep: (comment: Json) => boolean): Json {
  return Object.fromEntries(
    Object.entries(payload)
      .filter(([key]) => key !== 'questions')
      .map(([key, value]) =>
        key === 'comments' ? [key, (value as Json[]).filter((c) => keep(c))] : [key, value],
      ),
  );
}

describe("(d) an agent's submit asks nothing and suggests nothing in scope (Phase 1, 1.2)", () => {
  it('design review: a question is refused by the submit schema; the stored schema still reads it', () => {
    const contract = getStructuredContract('design_review@1');
    const parsed = contract.schema.safeParse(STORED_DESIGN_REVIEW);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['comments.1.kind']);
    expect(contract.storedSchema?.safeParse(STORED_DESIGN_REVIEW).success).toBe(true);
  });

  it('plan review: a question is refused by the submit schema; the stored schema still reads it', () => {
    const contract = getStructuredContract('plan_review@1');
    const parsed = contract.schema.safeParse(STORED_PLAN_REVIEW);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['comments.1.kind']);
    expect(contract.storedSchema?.safeParse(STORED_PLAN_REVIEW).success).toBe(true);
  });

  it("the protocol rule refuses an agent's question, in-scope suggestion and questions[]", () => {
    expect(protocolCodes('design_review@1', STORED_DESIGN_REVIEW)).toEqual([
      'review_comment_question',
      'review_questions_asked',
    ]);
    expect(protocolCodes('plan_review@1', STORED_PLAN_REVIEW)).toEqual([
      'blocking_finding_without_to_hold',
      'review_comment_question',
      'review_comment_suggestion_in_scope',
      'review_questions_asked',
    ]);
  });

  it('an out-of-scope suggestion passes the submit schema and the rule', () => {
    const design = withoutAsks(STORED_DESIGN_REVIEW, (c) => c['kind'] !== 'question');
    expect(getStructuredContract('design_review@1').schema.safeParse(design).success).toBe(true);
    expect(protocolCodes('design_review@1', design)).toEqual([]);
  });

  it("a person's stored verdict with every kind is not refused", () => {
    expect(protocolCodes('design_review@1', STORED_DESIGN_REVIEW, 'person')).toEqual([]);
    expect(protocolCodes('plan_review@1', STORED_PLAN_REVIEW, 'person')).toEqual([]);
  });
});

// ── (e)–(g) real records (plan-review-on-the-shared-doer-reviewer-base 0.4) ─────────────────────
//
// The same stored-record paths, over real records of every level and side captured from the copy
// of prod (`behaviour-baseline/doer-reviewer/`, README there): (e) what each record's contract
// reads of it through the protocol lookup; (f) the failed list each review would give a round —
// an agent's stamp, a verification's entry, a person's — and what each revise was handed; (g) the
// convergence rule over the real rounds that went back and forth. Pinned under
// `doer-reviewer/pinned/`; a moved file is listed in the phase that moves it.

describe('(e) real records through the review protocol', () => {
  for (const cr of capturedCrs()) {
    it(`cr-${String(cr.crNumber)}`, () => {
      pinnedJson(
        `doer-reviewer/pinned/review-protocol/cr-${String(cr.crNumber)}.json`,
        doerReviewerProtocolOf(cr),
      );
    });
  }

  it('every real review and doer record reads through its stored schema', () => {
    const unread = capturedCrs().flatMap((cr) =>
      Object.entries(doerReviewerProtocolOf(cr)).flatMap(([name, read]) =>
        (read as { read?: boolean }).read === false ? [`cr-${String(cr.crNumber)}/${name}`] : [],
      ),
    );
    expect(unread).toEqual([]);
  });
});

describe('(f) the failed list over real records', () => {
  for (const cr of capturedCrs()) {
    it(`cr-${String(cr.crNumber)}`, () => {
      pinnedJson(
        `doer-reviewer/pinned/failed-list/cr-${String(cr.crNumber)}.json`,
        doerReviewerFailedListsOf(cr),
      );
    });
  }
});

// The real rounds of a gate that went back and forth, by the captured records' names.
const ROUNDS: Record<number, ConvergenceRound[]> = {
  2: [
    {
      gate: 'design (L1)',
      round: 2,
      handedBy: ['design_review_l1.c1'],
      revise: 'solution_architect.c2',
      verdicts: ['design_review_l1.c2'],
      rejected: [],
    },
    {
      gate: 'plan (L1)',
      round: 2,
      handedBy: ['plan_review_l1.c1'],
      revise: 'release_planner.c2',
      verdicts: ['plan_review_l1.c2'],
      rejected: [],
    },
  ],
  13: [
    {
      gate: 'phase 1 code (L2)',
      round: 1,
      handedBy: [],
      revise: null,
      verdicts: ['local_verification.p1-c1'],
      rejected: ['local_verification.p1-c1'],
    },
  ],
  17: [
    {
      gate: 'detailed design (L3)',
      round: 1,
      handedBy: [],
      revise: null,
      verdicts: ['detailed_design_review_l3.c1'],
      rejected: ['detailed_design_review_l3.c1'],
    },
    {
      gate: 'phase 1 code (L3)',
      round: 1,
      handedBy: [],
      revise: null,
      verdicts: ['code_review_l3.p1-c3'],
      rejected: ['code_review_l3.p1-c3'],
    },
    {
      gate: 'phase 1 code (L3)',
      round: 2,
      handedBy: ['code_review_l3.p1-c3'],
      revise: 'developer.p1-c4',
      verdicts: ['code_review_l3.p1-c4'],
      rejected: [],
    },
    {
      gate: 'final review (L3)',
      round: 2,
      handedBy: ['cr_reviewer.c1'],
      revise: 'developer.c2',
      verdicts: ['cr_reviewer.c2'],
      rejected: [],
    },
  ],
};

describe('(g) convergence over the real rounds', () => {
  for (const [crNumber, rounds] of Object.entries(ROUNDS)) {
    it(`cr-${crNumber}`, () => {
      const n = Number(crNumber);
      pinnedJson(
        `doer-reviewer/pinned/convergence/cr-${crNumber}.json`,
        doerReviewerConvergenceOf(capturedCr(n), rounds, (name) => capturedRecord(n, name)),
      );
    });
  }
});
