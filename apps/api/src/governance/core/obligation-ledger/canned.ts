// What a hermetic run (the Null host, the conformance suite) says about the obligation ledger
// (design-review-convergence 7.3, 7.4): a canned doer changed nothing, so no obligation it owes
// applies to its work; a canned reviewer confirms every answer it is owed an attestation for —
// with a reason, and on a producer's `holds` the producer's own locator, which is where a canned
// reviewer "looked" (in-session-doer-validation 6.1). Derived from the same context the gate
// judges, so a canned payload always meets the ledger rule in the world it lands in — the e2e
// stack's sample-repo delivers obligations to the designer, the planner, the developer and their
// reviewers. A canned reviewer of the `dispute` scenario (obligation-list-review 2.3) disputes one
// owed `must` instead of confirming it (`cannedDispute`). Under a narrowed re-check
// (obligation-list-review-and-scoped-revision 4.3) a canned reviewer attests only what it owes now
// (`owedNow`): the confirms it carries get no row.

import type { DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';
import { levelOwesAnswer } from '@rogo/api-schemas';

import type { OwedAttestation } from './attestation-rule.js';
import { owedNow, producerAnswerOf } from './attestation-rule.js';
import type { ObligationGateContext } from './obligation-ledger-rule.js';
import { doerLedgerOf } from './obligation-ledger-rule.js';

const HERMETIC_REASON = 'The hermetic run changes nothing this obligation governs.';

/** One `holds` row per document that owes something, each owed obligation not applicable. */
export function cannedObligationAnswers(ctx: ObligationGateContext): DocumentConformance[] {
  const owed = (doerLedgerOf(ctx.answers)?.obligations ?? []).filter((o) =>
    levelOwesAnswer(o.level),
  );
  const documentIds = [...new Set(owed.map((obligation) => obligation.documentId))];
  return documentIds.map((documentId) => ({
    documentId,
    status: 'holds',
    items: owed
      .filter((obligation) => obligation.documentId === documentId)
      .map((obligation) => ({
        n: obligation.n,
        status: 'not_applicable',
        reason: HERMETIC_REASON,
      })),
  }));
}

/**
 * A `confirmed` for every obligation (and every blocking row of a list-less producer) owed now,
 * each with the hermetic reason, and on a producer's `holds` that answer's locator.
 */
export function cannedAttestations(ctx: ObligationGateContext): UpstreamConformance[] {
  const listed = owedNow(ctx.attestation).map((owed) => ({
    documentId: owed.documentId,
    obligationId: owed.id,
    activityType: owed.activityType,
    assessment: 'confirmed' as const,
  }));
  const delivered = ctx.attestation.delivered ?? null;
  const legacy = ctx.attestation.producers
    .filter((producer) => producer.ledger == null)
    .flatMap((producer) =>
      producer.rows
        .filter((row) => row.severity === 'blocking')
        .filter((row) => delivered === null || delivered.has(row.documentId))
        .map((row) => ({
          documentId: row.documentId,
          activityType: producer.activityType,
          assessment: 'confirmed' as const,
        })),
    );
  const producers = new Map(
    ctx.attestation.producers.map((producer) => [producer.activityType, producer]),
  );
  return [...listed, ...legacy].map((row) => {
    const producer = producers.get(row.activityType);
    const answer = producer === undefined ? null : producerAnswerOf(producer, row);
    const locator = answer?.status === 'holds' ? answer.locator : null;
    return { ...row, reason: HERMETIC_REASON, ...(locator !== null && { locator }) };
  });
}

const HERMETIC_DISPUTE_REASON =
  'The hermetic dispute scenario disputes this obligation in the first cycle of its gate.';
const HERMETIC_TO_HOLD =
  'The next revision answers this obligation again; the hermetic reviewer confirms it from the second cycle.';

// What a canned reviewer of the `dispute` scenario disputes (obligation-list-review 2.3).
export interface CannedDispute {
  // The canned attestations with the disputed obligation's row turned into the dispute.
  attestations: UpstreamConformance[];
  // The obligation disputed: the first `must` owed, on its producer's list.
  obligation: OwedAttestation;
  // The dispute's reason, and what its blocking finding says would make it hold.
  reason: string;
  toHold: string;
}

/**
 * The first `must` obligation owed now disputed, every other owed obligation confirmed as
 * `cannedAttestations` confirms it; null when no `must` is owed — a reviewer shown none has
 * nothing to send back on.
 */
export function cannedDispute(ctx: ObligationGateContext): CannedDispute | null {
  const obligation = owedNow(ctx.attestation).find((owed) => owed.level === 'must');
  if (obligation === undefined) return null;
  const attestations = cannedAttestations(ctx).map((row): UpstreamConformance => {
    if (row.activityType !== obligation.activityType || row.obligationId !== obligation.id) {
      return row;
    }
    return {
      documentId: row.documentId,
      obligationId: obligation.id,
      activityType: obligation.activityType,
      assessment: 'disputed',
      reason: HERMETIC_DISPUTE_REASON,
    };
  });
  return { attestations, obligation, reason: HERMETIC_DISPUTE_REASON, toHold: HERMETIC_TO_HOLD };
}
