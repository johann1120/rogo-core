import { type CompletionReviewReason, isNoteDown } from '@rogo/api-schemas';
import { reviewSendBackReasonPresent } from '../../doer-reviewer/completion-review-reasons.js';
// The `submit_design_review` gate (design-stage req §§18, 20–23).
//
// The schema refuses an "approved with conditions" carrying none. The gate
// also requires a domain finding or prepared mandatory completion reason for a send-back. What it cannot see is whether the
// verdict is about the design that actually exists: a comment anchored to a
// section nobody wrote, an answer to a question nobody asked, a verdict on a
// revision that has already moved on. Those are this gate's business.

import type { AttestationGateContext } from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { AssuranceLevel } from '../../domain/assurance-level.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import {
  allFindings,
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';

import type { DesignReviewVerdict } from './schema.js';

export interface DesignReviewGateContext {
  readonly completionReasons?: readonly CompletionReviewReason[];
  // The revision currently under review — the producer cycle whose documents
  // the reviewer was actually shown.
  revisionId: number;
  // `<doc>#<heading>` for every section the design rendered. A comment
  // anchored outside this set points at nothing a reader can open. The
  // reviewer's prompt lists this set (`targets.ts`), and `normalise` brings
  // a comment's spelling of one of them to the id itself.
  knownSections: string[];
  // Question ids the design left open and marked must-answer (req §21) —
  // listed in the prompt with their text, from the same derivation.
  mustAnswerQuestionIds: string[];
  // The triage's ids (`fr1`) of the requester questions Rogo adopted
  // (pipeline-efficiency #13). Not asked of the review, and listed in its
  // prompt as answered; `normalise` drops an answer to one, so it is neither
  // refused nor promoted to a decision. No rule below reads it.
  adoptedQuestionIds: string[];
  // The delivered `_rogo` document profile — what the reviewer's own rows, if it files any, are
  // stamped against (doc-catalog Phase 5). No longer owed: a reviewer attests its producer's
  // list (design-review-convergence 7.2). Its `pathExists` is the TRI-STATE variant.
  documents: DocumentConformanceGateContext;
  // The producers' lists this review was shown, for attestation (audit-pipeline Phase 7; 7.4).
  // Same tri-state `pathExists` as the documents, for re-checking a confirmed `holds` locator
  // against the worktree under review. Judged by the obligation ledger's rule, which the submit
  // gate appends by the contract's `attestsObligations` (7.6) — no rule below reads it.
  attestation: AttestationGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // The level the GATE told this review it is running at, or null when it was
  // not told — a lone run, or a verdict a person posted through the review
  // surface. Told, never sniffed from the activity type. No rule below reads it
  // since the "yes, if" pairing was retired (design-review-convergence 8.3).
  assuranceLevel: AssuranceLevel | null;
}

export type DesignReviewFinding =
  | { rule: 'revise_reason_missing' }
  | { rule: 'stale_revision'; claimed: number; current: number }
  // `known` is the whole valid set, so a refused reviewer can re-anchor from
  // the refusal alone instead of guessing a second spelling.
  | { rule: 'unknown_section'; anchors: string[]; known: string[] }
  | { rule: 'unanswered_must_answer'; ids: string[] }
  | { rule: 'unknown_question'; ids: string[]; known: string[] }
  | { rule: 'duplicate_comment_id'; ids: string[] }
  | { rule: 'duplicate_condition_id'; ids: string[] };

// Every rule is asked; every finding is rendered; ONE denial carries them all
// (design-review-convergence 1.2), as `designGateReason` does: a gate that
// stopped at the first failing rule cost a reviewer one resubmit per rule.
// Within a rule the first finding still wins — `mustAnswerRule` asks for
// unknown ids before missing ones — but across rules they are independent.
export function designReviewGateReason(
  payload: DesignReviewVerdict,
  ctx: DesignReviewGateContext,
): string | null {
  return gateReasonOf(designReviewGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code.
export function designReviewGateFindings(
  payload: DesignReviewVerdict,
  ctx: DesignReviewGateContext,
): GateFinding[] {
  return gateFindingsOf(allFindings(GATE_RULES, payload, ctx), renderDesignReviewFinding);
}

type Rule = (
  payload: DesignReviewVerdict,
  ctx: DesignReviewGateContext,
) => DesignReviewFinding | null;

// R1 — the verdict is about the revision the reviewer saw (req §18). Without
// this, "what exactly did I approve" has no answer once the design moves.
const revisionRule: Rule = (payload, ctx) =>
  payload.revisionId === ctx.revisionId
    ? null
    : { rule: 'stale_revision', claimed: payload.revisionId, current: ctx.revisionId };

// R2 — every comment anchors to a section that exists (req §20).
const anchorRule: Rule = (payload, ctx) => {
  const known = new Set(ctx.knownSections);
  // `sectionId` is the redline's section id (`design#approach`) — the same
  // id the review surface shows and a human's verdict posts. It already
  // names the document, so it is the whole anchor. A spelling of a known id
  // (`design.md#Approach`) was brought to it by the contract's `normalise`
  // before the schema parsed, so what is refused here names no section.
  const unknown = payload.comments
    .map((comment) => comment.sectionId)
    .filter((anchor) => !known.has(anchor));
  return unknown.length > 0
    ? { rule: 'unknown_section', anchors: [...new Set(unknown)], known: ctx.knownSections }
    : null;
};

// R3 — an approval answers every must-answer question (req §21). A revise
// does not have to: the design is going back anyway, and the questions go
// with it.
const mustAnswerRule: Rule = (payload, ctx) => {
  const unknownIds = payload.mustAnswer
    .map((answer) => answer.questionId)
    .filter((id) => !ctx.mustAnswerQuestionIds.includes(id));
  if (unknownIds.length > 0) {
    return {
      rule: 'unknown_question',
      ids: [...new Set(unknownIds)],
      known: ctx.mustAnswerQuestionIds,
    };
  }
  if (payload.verdict === 'revise') return null;
  const answered = new Set(payload.mustAnswer.map((answer) => answer.questionId));
  const missing = ctx.mustAnswerQuestionIds.filter((id) => !answered.has(id));
  return missing.length > 0 ? { rule: 'unanswered_must_answer', ids: missing } : null;
};

// R4 — ids are how a comment and a condition are referred to later; two
// things answering to one id makes both unaddressable.
const uniqueIdRule: Rule = (payload) => {
  const commentDupes = duplicates(payload.comments.map((comment) => comment.id));
  if (commentDupes.length > 0) return { rule: 'duplicate_comment_id', ids: commentDupes };
  const conditionDupes = duplicates(payload.conditions.map((condition) => condition.id));
  return conditionDupes.length > 0 ? { rule: 'duplicate_condition_id', ids: conditionDupes } : null;
};

// R6 — "Yes, if" (review-levels Phase 5) is retired (design-review-convergence 8.3): every
// blocking finding at every level now says what would make the work hold (`toHold`), judged by
// the review protocol's rule, which the submit gate appends by the contract's `reviewProtocol`.
// Conditions stay what an approve_with_conditions carries.

const GATE_RULES: Rule[] = [
  (payload, ctx) =>
    payload.verdict === 'revise' &&
    !reviewSendBackReasonPresent(
      payload.comments.some((comment) => !isNoteDown(comment)),
      ctx.completionReasons,
    )
      ? { rule: 'revise_reason_missing' }
      : null,
  revisionRule,
  anchorRule,
  mustAnswerRule,
  uniqueIdRule,
];

function duplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) dupes.add(id);
    seen.add(id);
  }
  return [...dupes];
}

export function renderDesignReviewFinding(finding: DesignReviewFinding): string {
  switch (finding.rule) {
    case 'revise_reason_missing': {
      return 'revise requires at least one section-anchored comment that is not a note_down, or a prepared mandatory completion condition';
    }
    case 'stale_revision': {
      return `This verdict names revision ${String(finding.claimed)}, but revision ${String(finding.current)} is the one under review — the design changed underneath you. Re-read the current revision, then re-submit.`;
    }
    case 'unknown_section': {
      return `Comment(s) anchored to section(s) that do not exist: ${finding.anchors.join(', ')}. A sectionId is one of the section ids the design renders, copied exactly: ${finding.known.join(', ') || 'none — the design rendered no sections'}. Re-anchor those comments, then re-submit.`;
    }
    case 'unanswered_must_answer': {
      return `Approving leaves must-answer question(s) unanswered: ${finding.ids.join(', ')}. Answer them, or request a revision instead, then re-submit.`;
    }
    case 'unknown_question': {
      return `Answer(s) given for question(s) the design never asked: ${finding.ids.join(', ')}. The must-answer question ids are: ${finding.known.join(', ') || 'none — leave mustAnswer empty'}. Answer only those, by those ids, then re-submit.`;
    }
    case 'duplicate_comment_id': {
      return `Duplicate comment id(s): ${finding.ids.join(', ')}. Every comment needs its own id so it can be tracked to resolution, then re-submit.`;
    }
    case 'duplicate_condition_id': {
      return `Duplicate condition id(s): ${finding.ids.join(', ')}. Every condition needs its own id so planning can discharge it, then re-submit.`;
    }
  }
}
