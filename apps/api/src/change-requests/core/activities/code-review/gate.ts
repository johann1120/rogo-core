// The code-review gate — the beyond-zod rules that make a LEVEL possible.
//
// The schema already forces a citation on every finding. What it cannot see
// is the world the finding lands in: whether the cited file exists, which
// cycle this is, and the level the gate placed the review at. Those are the
// things the rules here hold the reviewer to. The size of the batch is not
// one of them: there is no review window, and the reviewer reviews what it is
// given (cr-throughput-review-and-verification Phase 1).
//
// Note what is deliberately NOT a rule: a finding citing a file the worktree
// does not have is *dropped* (`admissibleFindings`), not denied. Denying
// would make the reviewer re-submit over a bad path; dropping keeps the rest
// of the review and leaves a count in the record. The gate denies only when
// the SHAPE of the verdict is wrong.

import type {
  CodeReviewPayload,
  CompletionAssessment,
  CompletionReviewReason,
} from '@rogo/api-schemas';
import { admissibleFindings, CODE_REVIEW_NIT_CAP } from '@rogo/api-schemas';
import type { AttestationGateContext } from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import { QUOTE_LINE_WINDOW } from '../../../../governance/core/obligation-ledger/evidence-checks.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { reviewSendBackReasonPresent } from '../../doer-reviewer/completion-review-reasons.js';
import type { AssuranceLevel } from '../../domain/assurance-level.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import {
  type MissingRequirementCase,
  type MissingRequirementSpec,
  missingByRequirement,
  missingCasesByRequirement,
  type RequirementSpecsFinding,
} from '../../structured-contract/checks/requirement-specs.js';
import {
  allFindings,
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import { requirementProofBlock, type SavedRequirementSpecs } from '../requirement-proof.js';
import { NIT_SUPPRESSION_AFTER_CYCLE } from './config.js';
import { type MisquotedFinding, misquotedFindings } from './finding-quotes.js';

export interface CodeReviewGateContext {
  readonly completionReasons?: readonly CompletionReviewReason[];
  readonly verificationCompletion?: CompletionAssessment | null;
  readonly requirementCompletion?: CompletionAssessment | null | undefined;
  readonly completion?: CompletionAssessment | null | undefined;
  readonly scopeCompletion?: CompletionAssessment | null | undefined;
  // The gate's cycle — the revision under review. 1 for a lone run.
  cycle: number;
  // The level the GATE told this review it is running at, or null when it was
  // not told — a lone run, or a person's verdict. Told, never sniffed: only a
  // run the gate placed at L2 or above owes the raised evidence bar.
  assuranceLevel: AssuranceLevel | null;
  // TRI-STATE worktree predicate: `null` = the snapshot failed, so nothing
  // is dropped and no citation is called invented.
  pathExists: ((relPath: string) => boolean) | null;
  // The delivered `_rogo` document profile — what the reviewer's own rows, if it files any, are
  // stamped against (doc-catalog Phase 5). No longer owed: a reviewer attests its producer's
  // list (design-review-convergence 7.2).
  documents: DocumentConformanceGateContext;
  // The developer's list this review was shown, for attestation (audit-pipeline Phase 7; 7.4).
  // Judged by the obligation ledger's rule, which the submit gate appends by the contract's
  // `attestsObligations` (7.6) — no rule below reads it.
  attestation: AttestationGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // The central requirement-spec check's result as the developer's delivery under review saved it
  // (design-levels-adoption 7.2, `code.requirement-specs`; plan-review-on-the-shared-doer-reviewer-
  // base 4.1): computed once, by the developer's gate, on the tree it delivered — read here, never
  // run again (a record from before Phase 4: the old re-run, `legacy-requirement-specs.ts`). Absent
  // or null: no developer delivery, or one whose check had nothing to look at.
  requirementSpecs?: SavedRequirementSpecs | null | undefined;
  // The worktree the review reads: where the submit reads the findings' files (9.3).
  worktreeRoot?: string;
  // The findings' files as the submit read them, by repo path (`prepareGate`,
  // `findingContentsOf`); a null entry was not read. Absent: not read — no quote is checked.
  findingContents?: ReadonlyMap<string, string | null>;
  // What the canned dispute cites (`openingQuoteOf`): a file every fixture carries and a quote of
  // its opening lines; null when neither is there.
  cannedCitation?: { file: string; quote: string } | null;
}

/**
 * The developer's saved `code.requirement-specs` result: its items and typed findings. `notChecked`
 * names why a saved result cannot be read (`findings_unread`: findings that do not parse): then
 * nothing it found is known, and an approval is refused for it (`design_tests_not_checked`), never
 * passed silently.
 */
export type { SavedRequirementSpecs } from '../requirement-proof.js';

export type CodeReviewGateFinding =
  | { rule: 'completion_not_eligible'; assessment: CompletionAssessment }
  | { rule: 'revise_reason_missing' }
  | { rule: 'nit_cap'; count: number; cap: number }
  | { rule: 'nits_suppressed'; cycle: number; ids: string[] }
  | { rule: 'unverified_blocking'; ids: string[] }
  | { rule: 'evidence_missing'; ids: string[] }
  | { rule: 'unverified_below_bar'; ids: string[]; level: number }
  | { rule: 'duplicate_finding_id'; ids: string[] }
  | { rule: 'all_findings_dropped'; count: number }
  | { rule: 'finding_quote_mismatch'; items: readonly MisquotedFinding[] }
  | {
      rule: 'design_test_missing';
      // The level the links came from, as the finding saved it.
      source: RequirementSpecsFinding['source'];
      // How the refusal names it (`SavedRequirementSpecs.sourceNames`).
      names?: string;
      missing: readonly MissingRequirementSpec[];
      // The named tests no spec declares; absent in a refusal built before them.
      missingCases?: readonly MissingRequirementCase[];
    }
  | { rule: 'design_tests_not_checked'; reason: string };

// Every rule is asked; every finding is rendered; ONE denial carries them all
// (design-review-convergence 7.6).
export function codeReviewGateReason(
  payload: CodeReviewPayload,
  ctx: CodeReviewGateContext,
): string | null {
  return gateReasonOf(codeReviewGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code (design-review-convergence 1.1).
export function codeReviewGateFindings(
  payload: CodeReviewPayload,
  ctx: CodeReviewGateContext,
): GateFinding[] {
  return gateFindingsOf(allFindings(GATE_RULES, payload, ctx), renderCodeReviewGateFinding);
}

type Rule = (
  payload: CodeReviewPayload,
  ctx: CodeReviewGateContext,
) => CodeReviewGateFinding | null;

// C1 — every finding needs its own id, or it cannot be tracked to resolution.
const uniqueIdRule: Rule = (payload) => {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const finding of payload.findings) {
    if (seen.has(finding.id)) dupes.add(finding.id);
    seen.add(finding.id);
  }
  return dupes.size > 0 ? { rule: 'duplicate_finding_id', ids: [...dupes] } : null;
};

// C2 — the nit cap. At most five ride in `findings`; the remainder is a
// count. Structural, because comprehensiveness-seeking critiques carry more
// hallucinations and more nitpicks than they carry defects.
const nitCapRule: Rule = (payload) => {
  const nits = payload.findings.filter((f) => f.severity === 'nit');
  return nits.length > CODE_REVIEW_NIT_CAP
    ? { rule: 'nit_cap', count: nits.length, cap: CODE_REVIEW_NIT_CAP }
    : null;
};

// C3 — after the first cycle nits are suppressed ENTIRELY. Cycle 2 exists to
// close must-fixes; a fresh crop of nits there just spends the gate's budget.
const nitSuppressionRule: Rule = (payload, ctx) => {
  if (ctx.cycle <= NIT_SUPPRESSION_AFTER_CYCLE) return null;
  const nits = payload.findings.filter((f) => f.severity === 'nit');
  return nits.length > 0
    ? { rule: 'nits_suppressed', cycle: ctx.cycle, ids: nits.map((f) => f.id) }
    : null;
};

// C6 — a BLOCKING finding may not be a hunch. Blocking is the severity that
// stops the pipeline, so it carries execution or static proof, never
// `unverified`. This is the admissible-evidence axis made machine-checkable.
const blockingEvidenceRule: Rule = (payload) => {
  const bad = payload.findings.filter(
    (f) => f.severity === 'blocking' && f.verification === 'unverified',
  );
  return bad.length > 0 ? { rule: 'unverified_blocking', ids: bad.map((f) => f.id) } : null;
};

// C7 — a finding that claims it was RUN says what was run. `static_confirmed`
// and `unverified` need no check; the two execution grades do — at least
// one evidence entry that is not blank.
const evidenceRule: Rule = (payload) => {
  const bad = payload.findings.filter(
    (f) =>
      (f.verification === 'reproduced' || f.verification === 'test_fails') &&
      !(f.evidence ?? []).some((entry) => entry.trim() !== ''),
  );
  return bad.length > 0 ? { rule: 'evidence_missing', ids: bad.map((f) => f.id) } : null;
};

// C8 — a `revise` whose every finding gets dropped for citing a file that is
// not there sends the producer back with nothing to act on. Say so instead.
const droppedRule: Rule = (payload, ctx) => {
  if (payload.verdict !== 'revise' || payload.findings.length === 0) return null;
  const { kept, dropped } = admissibleFindings(payload.findings, ctx.pathExists);
  return kept.length === 0 ? { rule: 'all_findings_dropped', count: dropped.length } : null;
};

// C8b — a finding's quote is at its line (model-step-tools 9.3), checked as the conformance rule
// checks a `quote_line` locator, on the bytes the submit read. A quote that is not there is
// refused with the line as it reads: the citation is what the developer is sent to.
const quoteRule: Rule = (payload, ctx) => {
  const misquoted = misquotedFindings(payload.findings, ctx.findingContents);
  return misquoted.length > 0 ? { rule: 'finding_quote_mismatch', items: misquoted } : null;
};

// C10 — repro-or-label (review-levels Phase 5). From L2 up an `unverified`
// finding rides only above a severity bar: `major` or worse, and carrying the
// label. Below that bar a suspicion is not worth a producer cycle — and a
// reviewer that reports what it suspects at the same weight as what it proved
// teaches everyone downstream to ignore both.
//
// This is the false-positive filter and the reason L2 exists. It is a gate
// rule rather than a prompt line because a prompt line is a request.
const unverifiedBarRule: Rule = (payload, ctx) => {
  if (ctx.assuranceLevel === null || ctx.assuranceLevel < 2) return null;
  const below = payload.findings.filter(
    (f) => f.verification === 'unverified' && (f.severity === 'minor' || f.severity === 'nit'),
  );
  return below.length > 0
    ? {
        rule: 'unverified_below_bar',
        ids: below.map((f) => f.id),
        level: ctx.assuranceLevel,
      }
    : null;
};

// C11 — every requirement's named spec (verified-review-cycle 11.3; design-levels-adoption 6.2,
// 7.2): an approval is refused while the central check finds one missing — on the developer's
// SAVED result, its `missing` paths and its `source` (plan-review-on-the-shared-doer-reviewer-base
// 4.1). The check holds only the plan's last phase to them — an earlier phase's spec may be a later
// phase's — so this refuses nothing earlier. The check is advisory at the developer's submit
// (principle 9); this refusal is the effect the existence check it re-homes always had. A saved
// result whose findings cannot be read cannot tell, so an approval of it is refused too, naming why.
const designTestsRule: Rule = (payload, ctx) => {
  if (ctx.requirementCompletion != null) return null;
  if (payload.verdict !== 'approve') return null;
  const blocked = requirementProofBlock(ctx.requirementSpecs);
  if (blocked === null) return null;
  if (blocked.kind === 'unavailable')
    return { rule: 'design_tests_not_checked', reason: blocked.reason };
  return {
    rule: 'design_test_missing',
    source: blocked.source,
    ...(blocked.names !== undefined && { names: blocked.names }),
    missing: blocked.missing,
    ...(blocked.missingCases.length > 0 && { missingCases: blocked.missingCases }),
  };
};

const GATE_RULES: Rule[] = [
  (payload, ctx) =>
    payload.verdict === 'revise' &&
    !reviewSendBackReasonPresent(payload.findings.length > 0, ctx.completionReasons)
      ? { rule: 'revise_reason_missing' }
      : null,
  uniqueIdRule,
  nitCapRule,
  nitSuppressionRule,
  blockingEvidenceRule,
  evidenceRule,
  unverifiedBarRule,
  droppedRule,
  quoteRule,
  (payload, ctx) => {
    const assessment = [
      ctx.completion,
      ctx.requirementCompletion,
      ctx.scopeCompletion,
      ctx.verificationCompletion,
    ].find((entry) => entry?.eligible === false);
    return payload.verdict === 'approve' && assessment != null
      ? { rule: 'completion_not_eligible', assessment }
      : null;
  },
  designTestsRule,
];

// How a missing-spec refusal names its links' source: as the source level declares it, else by the
// level's id.
function sourceNamesOf(finding: { source: string; names?: string }): string {
  return finding.names ?? `the \`${finding.source}\` level's verification names`;
}

export function renderCodeReviewGateFinding(finding: CodeReviewGateFinding): string {
  switch (finding.rule) {
    case 'revise_reason_missing': {
      return 'revise requires at least one cited finding or a prepared mandatory completion condition';
    }
    case 'completion_not_eligible': {
      const actions = finding.assessment.unresolved.map(
        (action) =>
          `${action.conditionId}: ${action.evidence?.reason ?? action.reasonId}; ${action.owner.capability}`,
      );
      return `This delivery has unresolved mandatory completion conditions: ${actions.join('; ')}. An approval cannot complete it. Retain the report and use its owning correction or person recovery action; do not expand the developer's scope.`;
    }
    case 'duplicate_finding_id': {
      return `Duplicate finding id(s): ${finding.ids.join(', ')}. Every finding needs its own id so it can be tracked to resolution, then re-submit.`;
    }
    case 'nit_cap': {
      return `${String(finding.count)} nits, cap is ${String(finding.cap)}. Keep the ${String(finding.cap)} that matter most, put the rest in suppressedNitCount as a number, then re-submit.`;
    }
    case 'nits_suppressed': {
      return `Nits are suppressed from cycle ${String(NIT_SUPPRESSION_AFTER_CYCLE + 1)} onwards; this is cycle ${String(finding.cycle)}. Drop ${finding.ids.join(', ')} — a defect inside this change is a dispute of the obligation it fails, never a raised nit — then re-submit.`;
    }
    case 'unverified_blocking': {
      return `Blocking finding(s) ${finding.ids.join(', ')} are marked verification 'unverified'. Blocking stops the pipeline, so it needs proof: have Rogo run the check that shows it (run_check), or confirm it statically — or lower the severity. Then re-submit.`;
    }
    case 'evidence_missing': {
      return `Finding(s) ${finding.ids.join(', ')} claim a check showed the defect ('reproduced' / 'test_fails') but name no evidence. Put the check Rogo ran for you (its kind and files) or the failing test's name in 'evidence', or drop to 'static_confirmed', then re-submit.`;
    }
    case 'all_findings_dropped': {
      return `All ${String(finding.count)} finding(s) cite files that are not in the worktree, so a revise would send the developer back with nothing to act on. Cite real paths from the diff, then re-submit.`;
    }
    case 'finding_quote_mismatch': {
      return [
        `Finding(s) quote text that is not within ${String(QUOTE_LINE_WINDOW)} lines of the line they cite — copy the source text at that line, or cite the line the text is on:`,
        ...finding.items.map((item) => {
          const reads = item.actual === '' ? '(an empty line)' : JSON.stringify(item.actual);
          return `- ${item.id} cites ${item.file}:${String(item.line)} quoting "${item.quote}", but line ${String(item.line)} reads: ${reads}`;
        }),
        'Then re-submit.',
      ].join('\n');
    }
    case 'design_test_missing': {
      const specs = missingByRequirement(finding.missing).map(
        ({ requirementId, paths }) =>
          `- \`${requirementId}\`: ${paths.map((path) => backticked(path)).join(', ')}`,
      );
      const cases = missingCasesByRequirement(finding.missingCases ?? []).map(
        (row) =>
          `- \`${row.requirementId}\`: no test titled ${row.cases.map((title) => JSON.stringify(title)).join(', ')} in ${row.specs.map((path) => backticked(path)).join(', ')}`,
      );
      return [
        ...(specs.length === 0
          ? []
          : [
              `This is the plan's last phase, and ${sourceNamesOf(finding)} specs the worktree does not have — an approval would ship requirements nothing proves:`,
              ...specs,
            ]),
        ...(cases.length === 0
          ? []
          : [
              `This is the plan's last phase, and ${sourceNamesOf(finding)} tests no spec declares — an approval would ship requirements nothing proves:`,
              ...cases,
            ]),
        'Send the code back (`revise`) with a blocking finding for each requirement, saying which spec or which test the developer writes, then re-submit.',
      ].join('\n');
    }
    case 'design_tests_not_checked': {
      return `The developer's delivery under review saved a \`code.requirement-specs\` result this review cannot read — not checked (${finding.reason}) — so an approval cannot tell whether every requirement's named spec is in the work, and this review never runs that check itself. Send the code back (\`revise\`) with a blocking finding asking for the delivery to be submitted again — its submit records the check — then re-submit.`;
    }
    case 'unverified_below_bar': {
      return `At review level ${String(finding.level)} an unverified finding rides only above a severity bar. Finding(s) ${finding.ids.join(', ')} are 'unverified' at minor/nit severity. Establish them — run a check with run_check and record 'reproduced', 'test_fails' or 'static_confirmed' — or drop them, then re-submit.`;
    }
  }
}

function backticked(text: string): string {
  return `\`${text}\``;
}
