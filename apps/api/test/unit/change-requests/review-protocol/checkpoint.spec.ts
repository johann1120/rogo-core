// verified-review-cycle 5.1 — a gate's checkpoints: each doer delivery with a digest per part,
// its claims and their verdicts, and the verdict ledger its round's reviewers left; the diff from
// one to the next, part by part with before and after; the whole-payload fallback for a doer that
// names no parts. 5.8 — the verifier across a revise — is `checkpoint-verifier.spec.ts`
// (isolated).

import type { Claim } from '@rogo/api-schemas';
import { describe, expect, it } from 'vitest';

import type { AdaptedDelivery } from '../../../../src/change-requests/core/review-protocol/adapter.js';
import {
  type Checkpoint,
  checkpointDiff,
  checkpointOf,
  checkpointsOf,
  deliveredPartsOf,
  WHOLE_PAYLOAD_PART,
} from '../../../../src/change-requests/core/review-protocol/checkpoint.js';
import type {
  ProtocolAttestation,
  ReviewerRef,
} from '../../../../src/change-requests/core/review-protocol/deliveries.js';

import { detail, doerDelivery, K1, K2, K2_FIXED, row } from './_checkpoints.js';
import { attestation } from './_entries.js';

function review(
  id: string,
  activityType: string,
  attestations: ProtocolAttestation[],
  outputData: Record<string, unknown> = {},
): AdaptedDelivery {
  const author: ReviewerRef = { activityType, memberKey: null };
  return {
    record: row(id, activityType, outputData),
    contract: { readPayload: (raw) => raw, reviewProtocol: { side: 'reviewer' } as never },
    payload: {},
    entry: { side: 'reviewer', author, findings: [], attestations },
    members: [],
  };
}

const VERDICT = {
  claimId: 'k1',
  verdict: 'holds',
  evidence: [],
  method: 'reading',
  verifier: null,
  inputsDigest: 'a'.repeat(32),
  claimDigest: 'b'.repeat(32),
  reads: [],
};

function partNames(checkpoint: Checkpoint): string[] {
  return checkpoint.parts.map((part) => part.part);
}

describe('a checkpoint (5.1)', () => {
  it('a digest per part in the doer’s vocabulary, its claims, verdicts and the round’s ledger', () => {
    const delivery = doerDelivery('dd-1', detail(), {
      claimVerdicts: [VERDICT, { claimId: 'k2', verdict: 'not-a-verdict' }],
    });
    const reviews = [
      review('r1', 'detailed_design_review_l2', [
        attestation('check.side-effects#1', 'confirmed', 'detailed_design'),
        attestation('check.side-effects#2', 'disputed', 'detailed_design'),
      ]),
      review(
        'r2',
        'detailed_design_review_l3',
        [attestation('check.side-effects#2', 'confirmed', 'detailed_design')],
        {
          carriedConfirms: [
            {
              producer: 'detailed_design',
              obligationId: 'check.side-effects#3',
              fromRecordId: 'r0',
              round: 1,
            },
          ],
          claimChallenges: [
            {
              activityType: 'detailed_design',
              claimId: 'k2',
              locators: ['src/trace/recordAgentTrace.ts:3'],
              verdict: null,
            },
            {
              activityType: 'solution_architect',
              claimId: 'k1',
              locators: ['x.ts:1'],
              verdict: null,
            },
          ],
        },
      ),
    ];
    const checkpoint = checkpointOf(delivery, { round: 2, reviews });
    expect(checkpoint).toMatchObject({
      round: 2,
      recordId: 'dd-1',
      activityType: 'detailed_design',
      wholePayload: false,
      changedClaims: ['k1', 'k2'],
    });
    expect(partNames(checkpoint)).toEqual([
      'summary',
      'verification',
      'narrative side-effects',
      'narrative observability',
      'file src/a.ts',
      'claim k1',
      'claim k2',
    ]);
    // Each part's value is what an edit of it replaces.
    expect(checkpoint.parts.find((part) => part.part === 'claim k1')?.value).toEqual(K1);
    expect(new Set(checkpoint.parts.map((part) => part.digest)).size).toBe(7);
    expect(checkpoint.claims.map((claim) => claim.id)).toEqual(['k1', 'k2']);
    // A malformed stored verdict is left out; the rest read as stored.
    expect(checkpoint.claimVerdicts.map((verdict) => verdict.claimId)).toEqual(['k1']);
    // The round's challenges of THIS producer's claims.
    expect(checkpoint.challenges).toEqual([
      { by: 'detailed_design_review_l3', recordId: 'r2', claimId: 'k2', verdict: null },
    ]);
    expect(
      checkpoint.ledger.map((entry) => [
        entry.obligationId,
        entry.standing,
        entry.assessments.map((one) => `${one.reviewer.activityType}:${one.assessment}`),
      ]),
    ).toEqual([
      ['check.side-effects#1', 'confirmed', ['detailed_design_review_l2:confirmed']],
      [
        'check.side-effects#2',
        'split',
        ['detailed_design_review_l2:disputed', 'detailed_design_review_l3:confirmed'],
      ],
      ['check.side-effects#3', 'confirmed', ['detailed_design_review_l3:confirmed']],
    ]);
    expect(checkpoint.ledger.at(2)?.assessments.at(0)?.carriedFrom).toBe('r0');
  });

  it('the same payload digests the same; a reviewer’s delivery is no checkpoint', () => {
    const one = checkpointOf(doerDelivery('dd-1', detail()), { round: 1 });
    const two = checkpointOf(doerDelivery('dd-2', detail()), { round: 1 });
    expect(two.parts).toEqual(one.parts);
    expect(two.payloadDigest).toBe(one.payloadDigest);
    expect(() => checkpointOf(review('r1', 'detailed_design_review_l2', []), { round: 1 })).toThrow(
      /no doer delivery/,
    );
  });

  it('the gate’s checkpoints: one per doer delivery, each with its own round’s reviews', () => {
    const deliveries = [
      doerDelivery('dd-1', detail()),
      review('r1', 'detailed_design_review_l2', [
        attestation('check.side-effects#2', 'disputed', 'detailed_design'),
      ]),
      doerDelivery('dd-2', detail({ claims: [K1, K2_FIXED] })),
      review('r2', 'detailed_design_review_l2', [
        attestation('check.side-effects#2', 'confirmed', 'detailed_design'),
      ]),
    ];
    const checkpoints = checkpointsOf(deliveries);
    expect(checkpoints.map((one) => [one.recordId, one.round, one.changedClaims])).toEqual([
      ['dd-1', 1, ['k1', 'k2']],
      ['dd-2', 2, ['k2']],
    ]);
    expect(checkpoints.map((one) => one.ledger.map((entry) => entry.standing))).toEqual([
      ['disputed'],
      ['confirmed'],
    ]);
  });
});

describe('the diff N → N+1 (5.1)', () => {
  it('parts added, changed and removed, each with before and after; the claims that moved', () => {
    const before = checkpointOf(doerDelivery('dd-1', detail()), { round: 1 });
    const after = checkpointOf(
      doerDelivery(
        'dd-2',
        detail({
          summary: ['Record the trace in order, once.'],
          narrative: '### Side effects\nNone.\n\n### Rollback\nRevert the row.\n',
          files: [
            { path: 'src/a.ts', change: 'modify' },
            { path: 'src/b.ts', change: 'add' },
          ],
          claims: [K2_FIXED, { ...K1, id: 'k3' }],
        }),
      ),
      { round: 2, previous: null },
    );
    const diff = checkpointDiff(before, after);
    expect(diff.from).toEqual({ recordId: 'dd-1', round: 1 });
    expect(diff.to).toEqual({ recordId: 'dd-2', round: 2 });
    expect(diff.added.map((change) => change.part)).toEqual([
      'narrative rollback',
      'file src/b.ts',
      'claim k3',
    ]);
    expect(diff.changed.map((change) => change.part)).toEqual(['summary', 'claim k2']);
    expect(diff.removed.map((change) => change.part)).toEqual([
      'narrative observability',
      'claim k1',
    ]);
    expect(diff.unchanged).toEqual(['verification', 'narrative side-effects', 'file src/a.ts']);
    const summary = diff.changed.at(0);
    expect(summary?.before?.value).toEqual(['Record the trace in order.']);
    expect(summary?.after?.value).toEqual(['Record the trace in order, once.']);
    expect(diff.added.at(0)?.before).toBeNull();
    expect(diff.removed.at(0)?.after).toBeNull();
    expect(diff.claims).toEqual({ added: ['k3'], changed: ['k2'], removed: ['k1'] });
  });

  it('nothing moved: every part unchanged, no claim moved', () => {
    const one = checkpointOf(doerDelivery('dd-1', detail()), { round: 1 });
    const two = checkpointOf(doerDelivery('dd-2', detail()), { round: 2, previous: one });
    const diff = checkpointDiff(one, two);
    expect([diff.added, diff.changed, diff.removed]).toEqual([[], [], []]);
    expect(diff.unchanged).toEqual(partNames(one));
    expect(two.changedClaims).toEqual([]);
  });

  it('counter-evidence on a claim is a change the verifier reads; its locators are not', () => {
    const one = checkpointOf(doerDelivery('dd-1', detail()), { round: 1 });
    const located = { ...K1, locators: ['src/trace/recordAgentTrace.ts:2'] };
    const countered = { ...K2, counterEvidence: ['src/trace/recordAgentTrace.ts:3'] } as Claim;
    const two = checkpointOf(doerDelivery('dd-2', detail({ claims: [located, countered] })), {
      round: 2,
      previous: one,
    });
    expect(two.changedClaims).toEqual(['k2']);
  });
});

describe('a doer that names no parts: the whole payload is one part', () => {
  const WHOLE = { side: 'doer', claimsOf: (payload: { claims?: Claim[] }) => payload.claims ?? [] };

  it('one part, `(payload)`; any change changes it; claims still tracked', () => {
    expect(deliveredPartsOf(WHOLE as never, { a: 1 })).toEqual({
      parts: [{ part: WHOLE_PAYLOAD_PART, value: { a: 1 } }],
      wholePayload: true,
    });
    const one = checkpointOf(doerDelivery('w-1', { a: 1, claims: [K1] }, {}, WHOLE as never), {
      round: 1,
    });
    const two = checkpointOf(doerDelivery('w-2', { a: 2, claims: [K1] }, {}, WHOLE as never), {
      round: 2,
      previous: one,
    });
    expect(one.wholePayload).toBe(true);
    expect(partNames(one)).toEqual([WHOLE_PAYLOAD_PART]);
    expect(checkpointDiff(one, two).changed.map((change) => change.part)).toEqual([
      WHOLE_PAYLOAD_PART,
    ]);
    expect(two.changedClaims).toEqual([]);
  });

  it('an adapter with `partsOf` but no `partValue` falls back too: no part could be digested', () => {
    const named = { side: 'doer', partsOf: () => ['summary'] };
    expect(deliveredPartsOf(named as never, { summary: 'x' }).wholePayload).toBe(true);
  });
});
