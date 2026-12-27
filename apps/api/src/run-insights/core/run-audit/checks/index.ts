// Every audit check (_plans/cr-retro/run-audit-service.md, "The checks"), one module each. A new
// check is its module, one line here and its id in a new set version (`check-sets.ts`); a changed
// one is its new version beside the old, which stays registered for the sets that name it.
//
// Two of `audit@10`'s checks read what a delivery's own contract says of it (`findings.origin@1`,
// `fixes.bad@1`: which parts a revise changed, which an anchor names) through the reader the
// composition root hands `registerAuditChecks` (`ReviewProtocolReads`); `auditChecks()` without
// one builds them over a reader that can say nothing, as `AUDIT_CHECKS` is — every id, title and
// severity is the same either way.

import {
  NO_REVIEW_PROTOCOL_READS,
  type ReviewProtocolReads,
} from '../ports/ReviewProtocolReads.port.js';
import { attestationQuality } from './attestation-quality.js';
import type { AuditCheck } from './audit-check.js';
import { checkWaivers } from './check-waivers.js';
import { costUnpriced } from './cost-unpriced.js';
import { designsSize } from './designs-size.js';
import { documentsDisputed, documentsDisputedNoMembers } from './documents-disputed.js';
import { documentsFreshFallback } from './documents-fresh-fallback.js';
import { documentsMissing } from './documents-missing.js';
import { documentsNotChecked } from './documents-not-checked.js';
import { documentsTruncated } from './documents-truncated.js';
import { documentsUnanswered } from './documents-unanswered.js';
import { documentsUnattested, documentsUnattestedNoMembers } from './documents-unattested.js';
import { doerClaims, doerClaimsExact } from './doer-claims.js';
import { findingsEscaped, findingsEscapedExact, findingsEscapedV2 } from './findings-escaped.js';
import { findingsOffList, findingsOffListExact } from './findings-off-list.js';
import { findingsOriginOf } from './findings-origin.js';
import { fixesBadOf } from './fixes-bad.js';
import { gatesBypassed } from './gates-bypassed.js';
import { gatesFailed } from './gates-failed.js';
import { gatesRounds, gatesRoundsV2 } from './gates-rounds.js';
import { obligationsDisputed, obligationsDisputedExact } from './obligations-disputed.js';
import {
  obligationsLedgerMismatch,
  obligationsLedgerMismatchExact,
} from './obligations-ledger-mismatch.js';
import { obligationsUnanswered, obligationsUnansweredExact } from './obligations-unanswered.js';
import {
  obligationsUnattested,
  obligationsUnattestedCarried,
  obligationsUnattestedExact,
} from './obligations-unattested.js';
import { panelsOneFamily } from './panels-one-family.js';
import { recordGaps } from './record-gaps.js';
import { reviewReadyCheck } from './review-ready-check.js';
import { reviewReadyCheckV2 } from './review-ready-check-v2.js';
import { runAttempts } from './run-attempts.js';
import { runCoverage, runCoverageV2 } from './run-coverage.js';
import { runDocumentLedger, runDocumentLedgerNoMembers } from './run-document-ledger.js';
import { runNumbers } from './run-numbers.js';
import { runNumbersV2 } from './run-numbers-v2.js';
import { runObligationLedger, runObligationLedgerExact } from './run-obligation-ledger.js';
import { runReviewThreads } from './run-review-threads.js';
import { stepsFailed } from './steps-failed.js';
import { stepsOverran, stepsOverranFrozenWindow } from './steps-overran.js';
import { stepsSteppedIn } from './steps-stepped-in.js';
import { submitsRejected } from './submits-rejected.js';
import { subscriptionsFailovers } from './subscriptions-failovers.js';
import { threadsEscalated } from './threads-escalated.js';
import { threadsUnanswered } from './threads-unanswered.js';
import { ticketsWaited } from './tickets-waited.js';
import { verdictsFlipped, verdictsFlippedExact } from './verdicts-flipped.js';

export type { AuditCheck, AuditSeverity } from './audit-check.js';

/** Every audit check, the review cycle's reading its deliveries through `reads`. */
export function auditChecks(reads: ReviewProtocolReads = NO_REVIEW_PROTOCOL_READS): AuditCheck[] {
  const checks: AuditCheck[] = [
    checkWaivers,
    documentsUnanswered,
    documentsMissing,
    documentsNotChecked,
    documentsTruncated,
    documentsFreshFallback,
    documentsDisputed,
    documentsUnattested,
    gatesFailed,
    gatesBypassed,
    submitsRejected,
    stepsFailed,
    stepsOverran,
    ticketsWaited,
    costUnpriced,
    subscriptionsFailovers,
    recordGaps,
    runNumbers,
    runDocumentLedger,
    runAttempts,
    // New in audit@2 (_plans/review-panels.md, 5.3).
    documentsDisputedNoMembers,
    documentsUnattestedNoMembers,
    panelsOneFamily,
    runDocumentLedgerNoMembers,
    // New in audit@3 (_plans/settings-registry/step-execution-limits.md, 4.2).
    stepsOverranFrozenWindow,
    // New in audit@4 (design-review-convergence 7.9, 7.10).
    obligationsUnanswered,
    obligationsUnansweredExact,
    obligationsUnattested,
    obligationsDisputed,
    obligationsDisputedExact,
    obligationsLedgerMismatch,
    obligationsLedgerMismatchExact,
    findingsOffList,
    findingsOffListExact,
    runObligationLedger,
    runObligationLedgerExact,
    runCoverage,
    runCoverageV2,
    // New in audit@5 (design-review-convergence 8.8, 8.9).
    threadsUnanswered,
    threadsEscalated,
    reviewReadyCheck,
    runReviewThreads,
    // New in audit@6 (in-session-doer-validation 10.3, 10.4).
    attestationQuality,
    doerClaims,
    doerClaimsExact,
    reviewReadyCheckV2,
    // New in audit@7 (obligation-list-review-and-scoped-revision 4.3).
    obligationsUnattestedCarried,
    obligationsUnattestedExact,
    // New in audit@8 (04-join-any-session, "Audit and run audit").
    stepsSteppedIn,
    // New in audit@10 (verified-review-cycle 0.5): the review cycle's live metrics.
    gatesRounds,
    findingsOriginOf(reads),
    verdictsFlipped,
    verdictsFlippedExact,
    findingsEscaped,
    fixesBadOf(reads),
    // New in audit@11 (verified-review-cycle 7.3): the escapes a gate recorded counted too.
    findingsEscapedV2,
    findingsEscapedExact,
    // New in audit@12 (CR-17): charged apart from estimated.
    runNumbersV2,
    // New in audit@13 (design-levels-adoption 10.1): each design's pages and claims.
    designsSize,
    gatesRoundsV2,
  ];
  return checks;
}

export const AUDIT_CHECKS: readonly AuditCheck[] = auditChecks();
