// A stored detailed-design delivery without `claims`, read through every path that reads one
// today (_plans/design-review-rework/verified-review-cycle.md, step 0.0 — the legacy paths). The
// plan's first adopter of claims is the detailed design; its deliveries recorded before that —
// CR-14's cycle-1 and cycle-2 `result.json`, `test/fixtures/behaviour-baseline/cr-14/` — must keep
// reading as they read now. Pinned in `behaviour-baseline/legacy/detailed-design-delivery.json`:
//
//   - the lossless repairs (`normalise`), the submit schema and the stored schema, and the review
//     protocol's lookup (`protocolContractLookup`, what a gate's history reads a record with);
//   - the doer adapter (`review-protocol.ts`): its decisions, its parts, what each rendered
//     section's anchor and each of the review's own anchors names, each part's value (by digest),
//     an `apply` of no edits, and what changed from cycle 1 to cycle 2;
//   - the answers it gives (`answersObligations.answersOf`), the stored output (`toOutput`: what
//     a later step reads — the payload by digest, the rest as written) and the rendered documents
//     (by digest);
//   - the gate's history over the recorded rounds (`gateDeliveriesOf`): each delivery's side, its
//     author, and a reviewer's findings and attestations, and the round each belongs to.
//
// Re-record: `UPDATE_BEHAVIOUR_BASELINE=1 pnpm exec vitest run --project default <this file>`,
// then `pnpm exec biome format --write test/fixtures/behaviour-baseline` (README.md).

import { flatLegacyView } from '@rogo/api-schemas';
import { beforeAll, describe, expect, it } from 'vitest';

import { detailedDesignContract } from '../../../src/change-requests/core/activities/detailed-design/index.js';
import type { SubmitDetailedDesignInput } from '../../../src/change-requests/core/activities/detailed-design/schema.js';
import { registerActivityContracts } from '../../../src/change-requests/core/activities/index.js';
import { gatePositionOf } from '../../../src/change-requests/core/gate-history/gate.js';
import type { DoerProtocolAdapter } from '../../../src/change-requests/core/review-protocol/adapter.js';
import {
  gateDeliveriesOf,
  roundsOf,
} from '../../../src/change-requests/core/review-protocol/deliveries.js';
import { protocolContractLookup } from '../../../src/change-requests/core/structured-contract/protocol-lookup.js';
import { payloadDigest } from '../../../src/shared/core/domain/content-digest.js';
import {
  DETAIL_CONTRACT_ID,
  detailGateContext,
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
} from '../../fixtures/behaviour-baseline/cr-14.js';
import { pinnedJson } from '../../fixtures/behaviour-baseline/pinned.js';

beforeAll(() => {
  registerActivityContracts();
});

const adapter = detailedDesignContract.reviewProtocol as DoerProtocolAdapter<
  SubmitDetailedDesignInput,
  unknown
>;

// Every section `detailed-design.md` renders, as a review anchors to it, and two that name none.
const ANCHORS = [
  'detailed-design#summary',
  'detailed-design#narrative',
  'detailed-design#files',
  'detailed-design#other-artifacts',
  'detailed-design#interface-changes',
  'detailed-design#data-model-changes',
  'detailed-design#analyses',
  'detailed-design#verification',
  'detailed-design#diagrams',
  'detailed-design#open-questions',
  'detailed-design#functional-areas',
  'design/detailed-design.md#Side effects',
  'design#approach',
  'apps/api/src/a.ts:12',
];

function issuePaths(result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) {
  return result.success ? [] : (result.error?.issues ?? []).map((issue) => issue.path.join('.'));
}

// An `apply` of no edits: whether it hands the payload back unchanged, or why it could not.
function applyNoEditsOf(
  applied: ReturnType<NonNullable<typeof adapter.apply>> | undefined,
  payload: SubmitDetailedDesignInput,
): string {
  if (applied === undefined) return 'no apply';
  if ('error' in applied) return `refused: ${applied.error}`;
  return payloadDigest(applied.payload) === payloadDigest(payload) ? 'unchanged' : 'changed';
}

// One recorded delivery, through every reader of a stored one.
function readOf(raw: Record<string, unknown>, reviewAnchors: readonly string[]) {
  const normalised = detailedDesignContract.normalise?.(raw, detailGateContext()) ?? raw;
  const payload = storedDetail(raw);
  const lookup = protocolContractLookup(DETAIL_CONTRACT_ID);
  const looked = lookup?.readPayload(raw) ?? null;
  const parts = adapter.partsOf?.(payload) ?? [];
  const applied = adapter.apply?.(payload, []);
  // The record's content as pinned: its flat view, the layout it was written in before
  // doer-reviewer 2.6 moved its parts under their own names (the writer's specs pin that layout).
  const output = flatLegacyView(detailOutput(payload, null));
  const { payload: outputPayload, documentConformance, ...hoisted } = output;
  const rendered = detailedDesignContract.render(
    payload,
    { crNumber: 14, crSlug: 'cost-baseline', crTitle: 'Cost baseline', degraded: false, today: '' },
    detailGateContext(),
  );
  return {
    hasClaims: 'claims' in raw,
    keys: Object.keys(raw),
    normaliseChangesIt: payloadDigest(normalised) !== payloadDigest(raw),
    submitSchemaRefuses: issuePaths(detailedDesignContract.schema.safeParse(normalised)),
    storedDigest: payloadDigest(payload),
    lookupReadsIt: looked !== null && payloadDigest(looked) === payloadDigest(payload),
    decisions: adapter.decisionsOf(payload),
    parts,
    partsAt: Object.fromEntries(
      [...ANCHORS, ...reviewAnchors].map((anchor) => [anchor, adapter.partsAt?.(anchor, payload)]),
    ),
    partValueDigests: Object.fromEntries(
      parts.map((part) => [part, payloadDigest(adapter.partValue?.(payload, part) ?? null)]),
    ),
    applyNoEdits: applyNoEditsOf(applied, payload),
    answers: (detailedDesignContract.answersObligations?.answersOf(payload) ?? []).map((row) => ({
      documentId: row.documentId,
      status: row.status,
      items: (row.items ?? []).map((item) => `${String(item.n)} ${item.status}`),
    })),
    output: {
      ...hoisted,
      payloadDigest: payloadDigest(outputPayload),
      documentConformanceDigest: payloadDigest(documentConformance),
    },
    rendered: rendered.map((doc) => ({
      relativePath: doc.relativePath,
      digest: payloadDigest(doc.content),
      bytes: doc.content.length,
    })),
    functionalAreaList:
      detailedDesignContract.functionalAreaListOf?.(payload, detailGateContext()) ?? null,
  };
}

describe('a stored detailed design without claims (CR-14, cycles 1 and 2)', () => {
  it('reads through normalise, the schemas, the adapter, toOutput, render and the gate history as it does today', () => {
    const raw1 = recorded('detailed_design.cycle-1');
    const raw2 = recorded('detailed_design.cycle-2');
    const rawReview = recorded('detailed_design_review_l3.cycle-1');
    expect('claims' in raw1 || 'claims' in raw2).toBe(false);
    const review = storedReview(rawReview);
    const reviewAnchors = [
      ...new Set(
        (review['comments'] as { sectionId?: string }[]).flatMap((comment) =>
          comment.sectionId === undefined ? [] : [comment.sectionId],
        ),
      ),
    ];
    const dd1 = storedDetail(raw1);
    const dd2 = storedDetail(raw2);

    // The gate's history as a later round reads it: the detail, the review, the revise.
    const records = [
      gateRecord(RECORD.detail1, PRODUCER, { stepKey: STEP.detail1 }, detailOutput(dd1, null)),
      gateRecord(
        RECORD.review1,
        REVIEWER,
        { stepKey: STEP.review1 },
        { contractId: REVIEW_CONTRACT_ID, decision: 'rejected', payload: rawReview },
      ),
      gateRecord(RECORD.detail2, PRODUCER, { stepKey: STEP.detail2 }, detailOutput(dd2, null)),
    ];
    const position = gatePositionOf(STEP.review2, REVIEWER);
    expect(position, 'the default definition holds the detailed-design gate').not.toBeNull();
    const deliveries =
      position === null ? [] : gateDeliveriesOf(records, position, protocolContractLookup, null);

    pinnedJson('legacy/detailed-design-delivery.json', {
      source: {
        cycle1:
          '_rogo/change-requests/CR-14-…/steps/default-cr-4--detailed_design/cycle-1/result.json',
        cycle2:
          '_rogo/change-requests/CR-14-…/steps/default-cr-5--detailed_design/cycle-2/result.json',
        review:
          '_rogo/change-requests/CR-14-…/steps/default-cr-5--detailed_design_review_l3/cycle-1/result.json',
      },
      cycle1: readOf(raw1, reviewAnchors),
      cycle2: readOf(raw2, reviewAnchors),
      whatChanged: adapter.whatChanged(dd1, dd2),
      gatePosition:
        position === null
          ? null
          : {
              gateStepId: position.gateStepId,
              producer: position.producer,
              validators: position.validators,
              role: position.role,
              cycle: position.cycle,
            },
      gateDeliveries: deliveries.map((delivery) => ({
        record: delivery.record.id,
        payloadDigest: payloadDigest(delivery.payload),
        entry: delivery.entry,
      })),
      rounds: roundsOf(deliveries.map((delivery) => delivery.entry)),
    });
  });
});
