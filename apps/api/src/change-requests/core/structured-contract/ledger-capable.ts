// The ledger capabilities a contract declares (design-review-convergence 7.2–7.6): a contract is a
// doer because it declares `answersObligations`, a reviewer because it declares
// `attestsObligations`, and each adapts its own payload shape (I, D). Declared here, apart from the
// gate that composes them (`obligations.ts`), so the registered obligation-ledger check
// (`checks/obligation-ledger.ts`) reads them without reaching back into that gate.

import type { ClaimChallenge, DocumentConformance, UpstreamConformance } from '@rogo/api-schemas';

import type { CitablePath } from '../../../governance/core/obligation-ledger/citable.js';
import type {
  ConditionRef,
  ObligationGateContext,
  ReviewFindingRef,
  VerdictPolicy,
} from '../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { RunObligations } from '../../../governance/core/obligation-ledger/owed-view.js';
import type { ReviewProtocolAdapter } from '../review-protocol/adapter.js';

// A doer: it answers the obligation list built from the documents it was delivered.
export interface AnswersObligations<TPayload, TGateCtx> {
  // Its answers — one `documentConformance` row per document, answered item by item.
  answersOf(payload: TPayload): readonly DocumentConformance[];
  // Files the accepted payload itself writes, which a citation may name though the worktree
  // snapshot predates them — the developer's created files; the documents a design or plan
  // submit renders, each with the sections it renders, so a `path#section` citation of one must
  // name one of them (`governance/core/obligation-ledger/citable.ts`). Absent: none.
  // A rendered file carries its `content` from the same pure render (in-session-doer-validation
  // 1.2): a `path:line` or a quote into work not on disk yet is checked against those bytes, and
  // the evidence step never reads such a file from disk.
  citablePaths?(payload: TPayload, ctx: TGateCtx): readonly CitablePath[];
  // Files the accepted payload removes from the work — the developer's deleted files: out of the
  // work's listing at submit, whatever the disk still says. Absent: none.
  removedPaths?(payload: TPayload): readonly string[];
  // Its work is code that exists by the end of its run (in-session-doer-validation Q3, Q4 — the
  // developer). Where it is: a named test that is not there refuses a `holds` (1.5), a document's
  // own `check:` runs against the work and a failed one refuses a `holds` (Phase 3). Absent: the
  // work is not code yet (a design, a plan) — a missing test and every document check are not
  // checked.
  codeExists?: true;
  // The ledger context its gate context built (`obligationGateContextFor`).
  contextOf(ctx: TGateCtx): ObligationGateContext;
}

// A reviewer: it attests its producers' lists and is held to a verdict that agrees with them.
export interface AttestsObligations<TPayload, TGateCtx> {
  attestationsOf(payload: TPayload): readonly UpstreamConformance[];
  // Its findings, each marked blocking or not by the contract's own weight word.
  findingsOf(payload: TPayload): readonly ReviewFindingRef[];
  verdictOf(payload: TPayload): string;
  verdictPolicy: VerdictPolicy;
  // The conditions of a conditional verdict, where the payload has them.
  conditionsOf?(payload: TPayload): readonly ConditionRef[];
  // The work it reviews is code that exists (a code review — in-session-doer-validation Q3): a
  // named test its confirm cites is checked as a doer's is, and one that is not there refuses
  // the confirm. Absent: the work under review is not code yet.
  codeExists?: true;
  // Its claim challenges (verified-review-cycle 3.5): a reviewer of a claim-stating doer may
  // challenge a claim the verifier found to hold, with the places that show it does not — the same
  // verifier re-reads them (`claim-challenge-check.ts`), and a dispute resting on a verified claim
  // is refused without one. Absent: it cannot challenge (its tool takes no `claimChallenges`).
  claimChallengesOf?(payload: TPayload): readonly ClaimChallenge[];
  contextOf(ctx: TGateCtx): ObligationGateContext;
}

// The slice of a contract the ledger reads.
export interface LedgerCapable<TPayload, TGateCtx> {
  answersObligations?: AnswersObligations<TPayload, TGateCtx>;
  attestsObligations?: AttestsObligations<TPayload, TGateCtx>;
  // Who it is and its review protocol: the claims its payload states are read through its doer
  // adapter (`claimsOf`) and keyed by its activity type (verified-review-cycle 1.4,
  // `claim-catalogue.ts`). Absent: it states none.
  activityType?: string;
  reviewProtocol?: ReviewProtocolAdapter<TPayload, TGateCtx>;
}

/**
 * The ledger contexts a run's gate judges with (model-step-tools 5.3), read through the contract's
 * own `contextOf` — what the `obligations` tool answers from. A side the contract does not declare
 * is null.
 */
export function runObligationsOf<TPayload, TGateCtx>(
  contract: LedgerCapable<TPayload, TGateCtx>,
  gateContext: TGateCtx,
): RunObligations {
  return {
    answers: contract.answersObligations?.contextOf(gateContext).answers ?? null,
    attestation: contract.attestsObligations?.contextOf(gateContext).attestation ?? null,
  };
}
