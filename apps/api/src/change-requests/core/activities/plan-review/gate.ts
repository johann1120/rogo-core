// The plan-review coverage gate (design-stage req §13) — the last place a
// requirement can quietly fall out of the pipeline.
//
// Everything upstream tracks coverage; this is where it is ENFORCED. The
// planning triage already computed `uncoveredRequirementIds` from its own
// phases, so the gate does not re-derive it and the reviewer does not get to
// assert it. Either every uncovered id is consciously accepted as out of
// scope — named, with a reason — or the plan does not pass.
//
// That asymmetry is deliberate: a reviewer may still decide a requirement is
// out of scope, but they have to say which one and why, and it lands in the
// record. What they cannot do is approve without noticing.

import {
  type CompletionReviewReason,
  isNoteDown,
  PLAN_REVIEW_VERDICT_MIN_LEVEL,
} from '@rogo/api-schemas';
import type { AttestationGateContext } from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { reviewSendBackReasonPresent } from '../../doer-reviewer/completion-review-reasons.js';
import type { AssuranceLevel } from '../../domain/assurance-level.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import {
  allFindings,
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import { unknownRequirementIds } from '../../structured-contract/prior-outputs.js';

import { planReviewCommentAnchor, type SubmitPlanReviewInput } from './schema.js';

export interface PlanReviewGateContext {
  readonly completionReasons?: readonly CompletionReviewReason[];
  // Computed by the planning triage, not asserted by anyone.
  uncoveredRequirementIds: string[];
  // The full requirement universe (R ids from intake, D ids derived by the
  // design) — so an out-of-scope acceptance cannot name something invented.
  // Empty when no set was recorded, which the shared membership rule reads
  // as "cannot check".
  requirementIds: string[];
  // The gate's cycle — the revision under review, as the gate-cycle step seeds it on every
  // validator run it makes. Absent: not told (a lone run, a person's verdict) — the first. Read by
  // the canned `dispute` reviewer only (obligation-list-review 2.3); no rule below reads it.
  cycle?: number;
  // Phase ids the plan declares, for anchoring comments.
  phaseIds: string[];
  // Step ids the plan declares, `<phase>.<step>` (`P2.S1`), for anchoring a comment on one step
  // (design-review-convergence 8.2). Absent: not told — a step anchor is not checked.
  stepIds?: string[];
  // The delivered `_rogo` document profile — what the reviewer's own rows, if it files any, are
  // stamped against (doc-catalog Phase 5). No longer owed: a reviewer attests its producers'
  // lists (design-review-convergence 7.2). Its `pathExists` is the TRI-STATE variant.
  documents: DocumentConformanceGateContext;
  // The producers' lists this review was shown, for attestation (audit-pipeline Phase 7; 7.4).
  // Judged by the obligation ledger's rule, which the submit gate appends by the contract's
  // `attestsObligations` (7.6) — no rule below reads it.
  attestation: AttestationGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // The level the GATE told this review it is running at, or null when it was
  // not told — a lone run, or a person's verdict through the review surface.
  // Told, never sniffed: it is what decides which verdicts are available, and
  // an untold run is not at a level to be constrained by.
  assuranceLevel: AssuranceLevel | null;
}

export type PlanReviewFinding =
  | { rule: 'send_back_reason_missing' }
  | { rule: 'uncovered_requirements'; ids: string[] }
  | { rule: 'out_of_scope_unknown'; ids: string[]; known: string[] }
  | { rule: 'out_of_scope_covered'; ids: string[] }
  | { rule: 'comment_unknown_phase'; phaseIds: string[]; known: string[] }
  | { rule: 'comment_unknown_step'; stepIds: string[]; known: string[] }
  | { rule: 'duplicate_comment_id'; ids: string[] }
  | { rule: 'verdict_above_level'; verdict: string; needs: number; level: number };

// Every rule is asked; every finding is rendered; ONE denial carries them all
// (design-review-convergence 7.6).
export function planReviewGateReason(
  payload: SubmitPlanReviewInput,
  ctx: PlanReviewGateContext,
): string | null {
  return gateReasonOf(planReviewGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code (design-review-convergence 1.1).
export function planReviewGateFindings(
  payload: SubmitPlanReviewInput,
  ctx: PlanReviewGateContext,
): GateFinding[] {
  return gateFindingsOf(allFindings(GATE_RULES, payload, ctx), renderPlanReviewFinding);
}

type Rule = (
  payload: SubmitPlanReviewInput,
  ctx: PlanReviewGateContext,
) => PlanReviewFinding | null;

// C1 — an out-of-scope acceptance must name a real requirement. Membership
// — and the skip when no set was recorded — is the shared rule's
// (`unknownRequirementIds`).
const knownIdRule: Rule = (payload, ctx) => {
  const unknown = unknownRequirementIds(
    payload.acceptedOutOfScope.map((e) => e.id),
    ctx.requirementIds,
  );
  return unknown === null
    ? null
    : { rule: 'out_of_scope_unknown', ids: unknown, known: ctx.requirementIds };
};

// C2 — accepting a COVERED requirement as out of scope is incoherent: some
// phase is going to build it either way.
const coveredRule: Rule = (payload, ctx) => {
  const uncovered = new Set(ctx.uncoveredRequirementIds);
  const wrong = payload.acceptedOutOfScope.map((e) => e.id).filter((id) => !uncovered.has(id));
  return wrong.length > 0 ? { rule: 'out_of_scope_covered', ids: [...new Set(wrong)] } : null;
};

// C3 — THE coverage gate. An approval accounts for every uncovered id.
// A revise does not: the plan is going back to be re-sliced anyway.
const coverageRule: Rule = (payload, ctx) => {
  if (payload.verdict === 'revise') return null;
  const accepted = new Set(payload.acceptedOutOfScope.map((e) => e.id));
  const unaccounted = ctx.uncoveredRequirementIds.filter((id) => !accepted.has(id));
  return unaccounted.length > 0 ? { rule: 'uncovered_requirements', ids: unaccounted } : null;
};

// C4 — a comment about a phase that does not exist helps nobody.
const phaseAnchorRule: Rule = (payload, ctx) => {
  const known = new Set(ctx.phaseIds);
  const unknown = payload.comments
    .map((comment) => comment.phaseId)
    .filter((id): id is string => id !== undefined)
    .filter((id) => !known.has(id));
  return unknown.length > 0
    ? { rule: 'comment_unknown_phase', phaseIds: [...new Set(unknown)], known: ctx.phaseIds }
    : null;
};

// C4b — so does one about a step the plan does not declare, or a step named with no phase.
const stepAnchorRule: Rule = (payload, ctx) => {
  const unknown = payload.comments.flatMap((comment) => {
    if (comment.stepId === undefined) return [];
    const anchor = planReviewCommentAnchor(comment);
    if (anchor === null) return [`(no phase).${comment.stepId}`];
    return ctx.stepIds === undefined || ctx.stepIds.includes(anchor) ? [] : [anchor];
  });
  return unknown.length > 0
    ? { rule: 'comment_unknown_step', stepIds: [...new Set(unknown)], known: ctx.stepIds ?? [] }
    : null;
};

const uniqueIdRule: Rule = (payload) => {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const comment of payload.comments) {
    if (seen.has(comment.id)) dupes.add(comment.id);
    seen.add(comment.id);
  }
  return dupes.size > 0 ? { rule: 'duplicate_comment_id', ids: [...dupes] } : null;
};

// C0 — the verdict set widens with the level, and this is what enforces it.
// `defer` is L2's (Stage-Gate "recycle"); `hold` and `kill` are L3's, because
// ending a change request is the one decision that must not be available to a
// routine review. The schema stays permissive so a stored payload from any
// level still parses; the gate is where the level does its work.
const verdictLevelRule: Rule = (payload, ctx) => {
  if (ctx.assuranceLevel === null) return null;
  const needs = PLAN_REVIEW_VERDICT_MIN_LEVEL[payload.verdict];
  return needs > ctx.assuranceLevel
    ? { rule: 'verdict_above_level', verdict: payload.verdict, needs, level: ctx.assuranceLevel }
    : null;
};

const GATE_RULES: Rule[] = [
  (payload, ctx) => {
    if (payload.verdict === 'approve') return null;
    const reasons = payload.verdict === 'revise' ? ctx.completionReasons : undefined;
    return reviewSendBackReasonPresent(
      payload.comments.some((comment) => !isNoteDown(comment)),
      reasons,
    )
      ? null
      : { rule: 'send_back_reason_missing' };
  },
  verdictLevelRule,
  knownIdRule,
  coveredRule,
  coverageRule,
  phaseAnchorRule,
  stepAnchorRule,
  uniqueIdRule,
];

export function renderPlanReviewFinding(finding: PlanReviewFinding): string {
  switch (finding.rule) {
    case 'send_back_reason_missing': {
      return 'every verdict other than approve requires a comment that is not a note_down; revise may instead name a prepared mandatory completion condition';
    }
    case 'uncovered_requirements': {
      return `Approving would leave requirement(s) ${finding.ids.join(', ')} in no phase at all — nobody would build them. Either send the plan back to cover them, or accept each one as out of scope with a reason, then re-submit.`;
    }
    case 'out_of_scope_unknown': {
      return `acceptedOutOfScope names requirement id(s) that do not exist: ${finding.ids.join(', ')}. Use ids from the requirement set (${finding.known.join(', ') || 'none recorded'}), then re-submit.`;
    }
    case 'out_of_scope_covered': {
      return `Requirement(s) ${finding.ids.join(', ')} are already covered by a phase, so accepting them as out of scope contradicts the plan. Drop them from acceptedOutOfScope, then re-submit.`;
    }
    case 'comment_unknown_phase': {
      return `Comment(s) anchored to phase(s) the plan does not declare: ${finding.phaseIds.join(', ')}. Anchor to a real phase (${finding.known.join(', ') || 'none declared'}) or drop the phaseId, then re-submit.`;
    }
    case 'comment_unknown_step': {
      return `Comment(s) anchored to step(s) the plan does not declare: ${finding.stepIds.join(', ')}. Anchor to a real step (${finding.known.join(', ') || 'none declared'}) with its phaseId, or drop the stepId, then re-submit.`;
    }
    case 'duplicate_comment_id': {
      return `Duplicate comment id(s): ${finding.ids.join(', ')}. Every comment needs its own id so it can be tracked to resolution, then re-submit.`;
    }
    case 'verdict_above_level': {
      return `Verdict '${finding.verdict}' is available from review level ${String(finding.needs)}; this review is running at level ${String(finding.level)}. Use 'approve' or 'revise' — or, if this genuinely needs the higher tier, say so in a comment and let the escalation come from the gate, not from the verdict.`;
    }
  }
}
