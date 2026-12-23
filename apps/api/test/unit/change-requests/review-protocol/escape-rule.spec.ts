// Escaped findings (verified-review-cycle 5.7, `review-protocol/escape-rule.ts`). From round 2 on,
// a reviewer judges what changed since the delivery its last verdict judged: a NEW blocking finding
// on a part that did not change — nor did the code it cites (a claim verdict's reads) — escaped that
// round. It is refused as blocking; kept with `escaped: true` it blocks nothing and is recorded on
// the reviewer's output with its target and `toHold` (`escapedFindings`), for 7.2 to route.
//
// On CR-14's recorded cycle-1 detailed design (`behaviour-baseline/cr-14/`): its L3 reviewer
// judged the cycle-1 delivery; the doer's next delivery edits one narrative sub-part.

import type { ClaimVerdict } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';
import { detailedDesignContract } from '../../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../../src/change-requests/core/activities/detailed-design/schema.js';
import { registerActivityContracts } from '../../../../src/change-requests/core/activities/index.js';
import { amendDelivery } from '../../../../src/change-requests/core/doer-reviewer/delivery.js';
import { gatePositionOf } from '../../../../src/change-requests/core/gate-history/gate.js';
import type {
  AdaptedDelivery,
  DoerProtocolAdapter,
  ReviewedDelivery,
  ReviewProtocolAdapter,
} from '../../../../src/change-requests/core/review-protocol/adapter.js';
import { gateDeliveriesOf } from '../../../../src/change-requests/core/review-protocol/deliveries.js';
import {
  type EscapeBasis,
  escapeBasisOf,
  escapedEntriesIn,
  escapedEntriesOf,
  escapeGateFindings,
  escapeRuleFindings,
} from '../../../../src/change-requests/core/review-protocol/escape-rule.js';
import { findingOrigin } from '../../../../src/change-requests/core/review-protocol/finding-projection.js';
import { getStructuredContract } from '../../../../src/change-requests/core/structured-contract/index.js';
import { protocolContractLookup } from '../../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import {
  detailOutput,
  gateRecord,
  PRODUCER,
  RECORD,
  REVIEW_CONTRACT_ID,
  REVIEWER,
  recorded,
  STEP,
  storedDetail,
  storedReview,
} from '../../../fixtures/behaviour-baseline/cr-14.js';

beforeAll(() => {
  registerActivityContracts();
});

const doer = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  unknown
>;
const run = { activityType: REVIEWER, memberKey: null };
const SIDE_EFFECTS = 'check.side-effects#1';

function edited(payload: SubmitDetailedDesignInput, heading: string): SubmitDetailedDesignInput {
  const marker = `### ${heading}\n`;
  const at = payload.narrative.indexOf(marker);
  if (at === -1) throw new Error(`no narrative heading ${heading}`);
  const end = at + marker.length;
  return {
    ...payload,
    narrative: `${payload.narrative.slice(0, end)}\nOne more sentence.\n${payload.narrative.slice(end)}`,
  };
}

function withClaim(payload: SubmitDetailedDesignInput): SubmitDetailedDesignInput {
  return {
    ...payload,
    claims: [
      {
        id: 'k1',
        kind: 'exists',
        statement: 'The request pricer logs through getLogger.',
        subject: { path: 'apps/api/src/agents/pricing/request-pricer.ts', symbol: 'priceRequest' },
        locators: [],
        expected: true,
      },
    ],
  };
}

function verdict(digest: string): ClaimVerdict {
  return {
    claimId: 'k1',
    verdict: 'holds',
    evidence: [],
    method: 'deterministic',
    verifier: null,
    inputsDigest: `inputs-${digest}`,
    claimDigest: 'claim-k1',
    reads: [{ path: 'apps/api/src/agents/pricing/request-pricer.ts', digest }],
  };
}

const base = () => withClaim(storedDetail(recorded('detailed_design.cycle-1')));

// The gate's deliveries: the doer's cycle-1 delivery, the reviewer's round-1 verdict, the doer's
// cycle-2 delivery — each detailed design with its claim verdicts.
function deliveriesOf(
  before: SubmitDetailedDesignInput,
  after: SubmitDetailedDesignInput,
  digests?: { before: string; after: string },
  afterInput: Record<string, unknown> = {},
): AdaptedDelivery[] {
  const verdicts = digests ?? { before: 'd1', after: 'd1' };
  const review = recorded('detailed_design_review_l3.cycle-1');
  const records = [
    gateRecord(
      RECORD.detail1,
      PRODUCER,
      { stepKey: STEP.detail1 },
      amendDelivery(detailOutput(before, null), { claims: [verdict(verdicts.before)] }),
    ),
    gateRecord(
      RECORD.review1,
      REVIEWER,
      { stepKey: STEP.review1 },
      { contractId: REVIEW_CONTRACT_ID, decision: 'rejected', payload: review },
    ),
    gateRecord(
      RECORD.detail2,
      PRODUCER,
      { stepKey: STEP.detail2, ...afterInput },
      amendDelivery(detailOutput(after, null), { claims: [verdict(verdicts.after)] }),
    ),
  ];
  const position = gatePositionOf(STEP.review2, REVIEWER);
  if (position === null) throw new Error('no detailed-design gate in the default definition');
  return gateDeliveriesOf(records, position, protocolContractLookup, null);
}

function reviewedOf(payload: SubmitDetailedDesignInput): ReviewedDelivery {
  return { recordId: RECORD.detail2, activityType: PRODUCER, payload, adapter: doer };
}

function basisOf(after: SubmitDetailedDesignInput, moved = false): EscapeBasis {
  const basis = escapeBasisOf(
    deliveriesOf(base(), after, { before: 'd1', after: moved ? 'd2' : 'd1' }),
    run,
    2,
  );
  if (basis === null) throw new Error('no escape basis');
  return basis;
}

const finding = (over: Record<string, unknown> = {}) => ({
  id: 'c9',
  anchor: null,
  text: 'The crash point after the write has no recovery.',
  blocking: true,
  obligationId: SIDE_EFFECTS,
  toHold: 'Recovery for the crash after the write is named in `claim:k1`.',
  ...over,
});

describe('the escape basis (verified-review-cycle 5.7)', () => {
  it('names the parts unchanged since the delivery the reviewer last judged', () => {
    const basis = basisOf(edited(base(), 'Harness impact'));
    expect(basis.judged).toEqual({ recordId: RECORD.detail1, round: 1 });
    expect(basis.reviewedRecordId).toBe(RECORD.detail2);
    expect(basis.unchanged).toContain('narrative side-effects');
    expect(basis.unchanged).toContain('claim k1');
    expect(basis.unchanged).not.toContain('narrative harness-impact');
  });

  it('a claim whose verdict read a file whose digest moved is not unchanged: its cited code changed', () => {
    expect(basisOf(base(), true).unchanged).not.toContain('claim k1');
    expect(basisOf(base(), false).unchanged).toContain('claim k1');
  });

  it('nothing escapes in round 1, for a reviewer new to the gate, or for a doer that writes the worktree', () => {
    const deliveries = deliveriesOf(base(), base());
    expect(escapeBasisOf(deliveries, run, 1)).toBeNull();
    expect(
      escapeBasisOf(deliveries, { activityType: 'detailed_design_review_l2', memberKey: null }, 2),
    ).toBeNull();
    const written = deliveriesOf(base(), base()).map((delivery) =>
      delivery.record.id === RECORD.detail2
        ? {
            ...delivery,
            record: {
              ...delivery.record,
              outputData: amendDelivery(delivery.record.outputData ?? {}, {
                delivered: { deliveredTree: 'tree-2' },
              }),
            },
          }
        : delivery,
    );
    expect(escapeBasisOf(written, run, 2)).toBeNull();
  });
});

describe('the escape rule (verified-review-cycle 5.7)', () => {
  const after = edited(base(), 'Harness impact');

  it('uses an exact open predecessor, not the same part or a previously disputed obligation', () => {
    const id = findingOrigin('review-1', 'local').id;
    const target = 'narrative side-effects';
    const obligationId = 'check.side-effects#3';
    const judge = (extra: Record<string, unknown>) =>
      escapeRuleFindings({
        submittedBy: 'agent',
        findingProtocol: 2,
        reviewed: reviewedOf(after),
        basis: basisOf(after),
        owed: [{ id, producer: PRODUCER, obligationId, target }],
        findings: [finding({ target, obligationId, ...extra })],
      }).map((item) => item.rule);
    expect(judge({})).toEqual(['blocking_finding_escaped']);
    expect(judge({ predecessor: findingOrigin('other-review', 'local').id })).toEqual([
      'blocking_finding_escaped',
    ]);
    expect(judge({ predecessor: id })).toEqual([]);
    expect(judge({ predecessor: id, obligationId: SIDE_EFFECTS })).toEqual([
      'blocking_finding_escaped',
    ]);
    expect(
      judge({
        relevance: {
          basis: 'obligation',
          source: obligationId,
          path: 'crash after write',
          failure: 'write is lost',
          impact: 'incorrect recovery',
          evidence: ['claim:k1'],
          missedOriginal: 'The initial review considered only successful writes.',
        },
      }),
    ).toEqual([]);
  });

  it('refuses a new blocking finding on an unchanged part as blocking', () => {
    const findings = escapeRuleFindings({
      submittedBy: 'agent',
      findings: [finding({ target: 'narrative side-effects' })],
      reviewed: reviewedOf(after),
      basis: basisOf(after),
    });
    expect(findings).toEqual([
      {
        rule: 'blocking_finding_escaped',
        findings: [{ id: 'c9', obligationId: SIDE_EFFECTS, target: 'narrative side-effects' }],
        judgedRound: 1,
      },
    ]);
  });

  it('keeps a blocking finding on a changed part, a repeat of an owed row, and a person’s verdict', () => {
    const basis = basisOf(after);
    const reviewed = reviewedOf(after);
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [finding({ target: 'narrative harness-impact' })],
        reviewed,
        basis,
      }),
    ).toEqual([]);
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [finding({ target: 'narrative side-effects' })],
        reviewed,
        basis,
        owed: [
          { producer: PRODUCER, obligationId: SIDE_EFFECTS, target: 'narrative side-effects' },
        ],
      }),
    ).toEqual([]);
    expect(
      escapeRuleFindings({
        submittedBy: 'person',
        findings: [finding({ target: 'narrative side-effects' })],
        reviewed,
        basis,
      }),
    ).toEqual([]);
  });

  it('keeps a finding this reviewer raised in an earlier round: an obligation it disputed then is no new finding', () => {
    // CR-14's round-1 L3 verdict disputed check.side-effects#3.
    expect(basisOf(after).raised).toContain('obligation detailed_design check.side-effects#3');
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [
          finding({ target: 'narrative side-effects', obligationId: 'check.side-effects#3' }),
        ],
        reviewed: reviewedOf(after),
        basis: basisOf(after),
      }),
    ).toEqual([]);
  });

  it('accepts the finding kept as an escape, and refuses an escape that is none or names no toHold', () => {
    const basis = basisOf(after);
    const reviewed = reviewedOf(after);
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [finding({ target: 'narrative side-effects', blocking: false, escaped: true })],
        reviewed,
        basis,
      }),
    ).toEqual([]);
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [finding({ target: 'narrative harness-impact', blocking: false, escaped: true })],
        reviewed,
        basis,
      }).map((entry) => entry.rule),
    ).toEqual(['escaped_finding_not_escaped']);
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [finding({ target: 'narrative side-effects', blocking: false, escaped: true })],
        reviewed,
      }).map((entry) => entry.rule),
    ).toEqual(['escaped_finding_not_escaped']);
    expect(
      escapeRuleFindings({
        submittedBy: 'agent',
        findings: [
          finding({
            target: 'narrative side-effects',
            blocking: false,
            escaped: true,
            toHold: undefined,
          }),
        ],
        reviewed,
        basis,
      }).map((entry) => entry.rule),
    ).toEqual(['escaped_finding_incomplete']);
  });
});

function reviewAdapter(): ReviewProtocolAdapter<Record<string, unknown>, unknown> {
  return getStructuredContract(REVIEW_CONTRACT_ID).reviewProtocol as ReviewProtocolAdapter<
    Record<string, unknown>,
    unknown
  >;
}

// A stored detailed-design review with one comment: a must_fix on the side-effects sub-part.
function reviewWith(comment: Record<string, unknown>): Record<string, unknown> {
  return storedReview({
    ...recorded('detailed_design_review_l3.cycle-1'),
    comments: [
      {
        id: 'c9',
        doc: 'design/detailed-design.md',
        sectionId: 'detailed-design#narrative',
        comment: ['The crash point after the write has no recovery.'],
        kind: 'must_fix',
        obligationId: SIDE_EFFECTS,
        toHold: 'Recovery for the crash after the write is named in `claim:k1`.',
        target: 'narrative side-effects',
        ...comment,
      },
    ],
  });
}

describe('through the detailed-design review contract (5.7: refused, then recorded)', () => {
  const after = edited(base(), 'Harness impact');
  const adapter = reviewAdapter;
  const review = reviewWith;
  const ctx = () => ({
    reviewProtocol: {
      submittedBy: 'agent' as const,
      run,
      round: 2,
      reviewed: reviewedOf(after),
      escapeBasis: basisOf(after),
    },
  });

  it('preserves the exact review origin of a nonblocking escape through correction capture', () => {
    const protocol = {
      ...ctx().reviewProtocol,
      findingProtocol: 2 as const,
      findingReviewId: 'rv-2',
    };
    const kept = review({ escaped: true });
    const entries = escapedEntriesOf(
      adapter(),
      kept,
      { reviewProtocol: protocol },
      {
        reviewer: REVIEWER,
        attested: { [PRODUCER]: 'digest' },
      },
    );
    expect(entries[0]?.origin).toEqual(findingOrigin('rv-2', 'c9'));
    const output = {
      identity: { side: 'reviewer', recordId: 'rv-2' },
      run: { findingProtocol: 2 },
      escapes: entries,
    };
    expect(escapedEntriesIn(output)).toEqual(entries);
    expect(() =>
      escapedEntriesIn({ ...output, identity: { side: 'reviewer', recordId: 'wrong' } }),
    ).toThrow('originating review');
  });

  it('refuses the must_fix on the unchanged part, and records it once kept as an escape', () => {
    expect(escapeGateFindings(adapter(), review({}), ctx()).map((entry) => entry.code)).toEqual([
      'blocking_finding_escaped',
    ]);
    const kept = review({ escaped: true });
    expect(escapeGateFindings(adapter(), kept, ctx())).toEqual([]);
    // Kept as an escape it blocks nothing.
    const reviewer = adapter();
    if (reviewer.side !== 'reviewer') throw new Error('the review contract is no reviewer');
    expect(reviewer.findingsOf(kept)).toEqual([
      expect.objectContaining({ id: 'c9', blocking: false, escaped: true }),
    ]);
    const entries = escapedEntriesOf(adapter(), kept, ctx(), {
      reviewer: REVIEWER,
      attested: { [PRODUCER]: 'ledger-digest' },
    });
    expect(entries).toEqual([
      {
        source: 'reviewer',
        reviewer: REVIEWER,
        producer: PRODUCER,
        obligationId: SIDE_EFFECTS,
        ledgerDigest: 'ledger-digest',
        deliveryRecordId: RECORD.detail2,
        reason: 'The crash point after the write has no recovery.',
        toHold: 'Recovery for the crash after the write is named in `claim:k1`.',
        anchor: 'detailed-design#narrative',
        findingId: 'c9',
        target: 'narrative side-effects',
      },
    ]);
    // Stored on the output, it reads back whole: the durable record of the escape.
    expect(escapedEntriesIn({ escapedFindings: entries })).toEqual(entries);
  });
});
