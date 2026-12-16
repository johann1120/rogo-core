// The reading claim verifier (verified-review-cycle 3.2): given claims a doer's delivery states about
// EXISTING code that the deterministic checks leave to reading (mainly `order`), does each hold?
//
// A port because the verifier is an agent run, and because its answer must be fakeable: every test
// states the verifications it wants. Unlike the obligation judge (`ObligationJudge.port.ts`, which
// answers from its prompt alone, with no tools), the verifier READS: it runs with the repository's
// read tools in the run's worktree — a look-only copy of it on a harness that cannot hold a
// read-only run — and answers each claim's ONE open question, built from the claim's subject and
// never from its answer, with a certificate: the premises, the path it traced (file:line per step)
// and every file it read. The adapter compares that answer to the claim's `expected`: the verifier
// itself is never told what the doer claimed (a counter-evidence run is told the doer's statement
// and places, 3.4, labelled as the author's word, never as evidence; a challenge run, 3.5, the
// places a reviewer points at and nothing the reviewer argued).
//
// Which agent verifies is pinned (`CLAIM_VERIFIER_PROFILE`) and recorded on every verdict with the
// prompt's version; it never depends on who the doer is. A verifier that times out, spends its turn
// budget, answers out of shape or fails is NOT VERIFIED — never a pass, never a refutation: the
// check asks again, and then fails the step (`claim-verifier-check.ts`).

import type {
  ClaimEvidenceSpan,
  ClaimKind,
  ClaimVerdictValue,
  ClaimVerifierIdentity,
} from '@rogo/api-schemas';

import type { LookOnlyCopyAccess } from '../../../models/core/domain/subscriptions/look-only-copy.js';

// One claim the verifier is asked about.
export interface ClaimVerifierItem {
  claimId: string;
  kind: ClaimKind;
  // What the question is about: the file, and the symbol, event, span, key or script in it.
  subject: { path: string; symbol?: string | undefined };
  // What the claim asserts, in its kind's shape. NEVER in the prompt: the adapter compares the
  // verifier's answer to it. For `order`, the two steps — the question names both, in a neutral
  // order.
  expected: unknown;
  // A re-run on counter-evidence (3.4): the doer's statement and the places it says show the claim
  // holds, and what the verifier answered before.
  counterEvidence?: {
    statement: string;
    locators: readonly string[];
    previous?: { answer?: string; evidence: readonly ClaimEvidenceSpan[] };
  };
  // A re-run on a reviewer's challenge (3.5): the places a reviewer says show the claim does NOT
  // hold — locators only, never its argument — and what the verifier answered before. The claim's
  // statement is not told: the question stays open.
  challenge?: {
    locators: readonly string[];
    previous?: { answer?: string; evidence: readonly ClaimEvidenceSpan[] };
  };
}

// An accepted known fact (verified-review-cycle 10.2, `_docs/features/known-facts.md`) on the
// functional area of a file some questions are about: a document's own words a person accepted,
// with where they are. Context for the question, never its answer — the claim's statement and
// `expected` stay out of the prompt as before; the verifier is told to check a fact's source itself
// and never to answer from a fact alone.
export interface ClaimVerifierKnownFact {
  key: string;
  functionalArea: string;
  statement: string;
  source: { path: string; line?: number };
  quote: string;
  // The questions (claim ids) whose subject's functional area it is on.
  claimIds: readonly string[];
}

export interface ClaimVerifierRequest {
  items: readonly ClaimVerifierItem[];
  // The run's accepted known facts on the items' areas (10.2). Absent or empty: none.
  knownFacts?: readonly ClaimVerifierKnownFact[];
  // Where the verifier reads: the run's worktree, and — for a harness that cannot hold a read-only
  // run (`readOnly: 'checked'`) — a look-only copy of it the subscription gate opens and removes.
  workspace: { cwd: string; lookOnlyCopy?: LookOnlyCopyAccess };
  // Per claim in the batch: tool calls (in the harness's unit) and wall clock. A batch of n is
  // given n times each.
  budget: { turnsPerClaim: number; msPerClaim: number };
  scope: { repositoryId?: string; changeRequestId?: string };
  // Cancels the call: the step's cancellation.
  signal?: AbortSignal;
  correlationId?: string;
  // Captured by a caller that already resolved its execution settings.
  maxUpstreamRetries?: number;
}

// What the verifier found of one claim: its answer compared to the claim's `expected`.
export interface ClaimVerification {
  claimId: string;
  verdict: ClaimVerdictValue;
  // The verifier's answer in its own words, one line (`order`: the step it found first).
  answer: string;
  // Why it could not tell, when it could not (`undeterminable`).
  cannotTell?: string;
  // What it relied on, and the path it traced: file:line per step.
  premises: string[];
  evidence: ClaimEvidenceSpan[];
  // Every file it read, repo-relative.
  filesRead: string[];
}

export type ClaimVerifierUnavailable =
  // Its wall-clock budget ran out.
  | 'timeout'
  // Its turn budget ran out before it answered.
  | 'budget'
  // It answered, but not in the shape asked.
  | 'invalid'
  | 'failed';

export type ClaimVerifierResult =
  | {
      ok: true;
      // One per item it answered, in the order asked; an item it left out is not here.
      verifications: ClaimVerification[];
      verifier: ClaimVerifierIdentity;
    }
  | {
      ok: false;
      reason: ClaimVerifierUnavailable;
      // Why, in one line: Rogo's own words, never the model's.
      detail?: string;
      // What the failure was decided on: the verifier's reply, bounded and scrubbed.
      evidence?: string;
    };

export interface IClaimVerifier {
  // Never throws.
  verify(request: ClaimVerifierRequest): Promise<ClaimVerifierResult>;
}

let _impl: IClaimVerifier | undefined;

export function registerClaimVerifier(impl: IClaimVerifier): void {
  _impl = impl;
}

export function getClaimVerifier(): IClaimVerifier {
  if (!_impl) {
    throw new Error('IClaimVerifier not wired. Call wireSharedPorts() first.');
  }
  return _impl;
}

export function resetClaimVerifier(): void {
  _impl = undefined;
}
