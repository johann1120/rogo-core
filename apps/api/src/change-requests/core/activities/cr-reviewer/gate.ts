// The `submit_review` gate — the two coherence rules the merge verdict owes.
//
// They live here rather than as schema `.refine()`s on purpose. A refinement
// reaches the model as "invalid_custom at $" and it re-submits the same shape
// with a reworded string; a gate rule reaches it as a sentence saying what to
// do instead, which is the whole reason the submit seam has a gate at all.
//
// Nothing outside the payload decides whether the verdict is coherent — no revision to be stale
// against, no section ids to anchor to, no upstream coverage computation to be held to. The
// context carries the producers' lists this reviewer attests (audit-pipeline Phase 7;
// design-review-convergence 7.4), judged by the obligation ledger's rule, which the submit gate
// appends by the contract's `attestsObligations` — no rule below reads it. The adopted
// assumptions ride along for the renderer only.

import type {
  CompletionAssessment,
  CompletionReviewReason,
  FunctionalAreaCheck,
} from '@rogo/api-schemas';
import type { AttestationGateContext } from '../../../../governance/core/obligation-ledger/attestation-rule.js';
import type {
  SendBackReason,
  SubmittedBy,
} from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import { parseLocator } from '../../../../shared/core/domain/citation/index.js';
import type { AdoptedAssumption } from '../../domain/adopted-assumptions.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import { functionalAreaRemedy } from '../../scope/functional-area-remedy.js';
import {
  allFindings,
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';

import { developerLevel } from '../developer/level.js';
import type { SubmitReviewInput } from './schema.js';

export interface CrReviewGateContext {
  readonly recordedCompletion?: CompletionAssessment | null;
  readonly verificationCompletion?: CompletionAssessment | null;
  readonly planCompletion?: CompletionAssessment | null | undefined;
  readonly requirementCompletion?: CompletionAssessment | null | undefined;
  readonly completionReasons?: CompletionReviewReason[];
  readonly scopeCompletion?: CompletionAssessment | null | undefined;
  attestation: AttestationGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // The requester questions Rogo answered with the design triage's stated
  // assumption (pipeline-efficiency #13). Read by no rule: final-review.md
  // lists them for the requester.
  adoptedAssumptions: AdoptedAssumption[];
  // The newest functional area check (15-functional-domain-gates) — a final-review fix's, else the
  // last phase commit's: its before-PR findings — code off the change request's list, a new
  // functional area never written, an entry nothing lands in, map lint the change made worse.
  // Null: no check was recorded (a CR from before 15, or no commit).
  functionalAreaCheck?: FunctionalAreaCheck | null;
  // Those findings as the gate's own reasons to send the change back
  // (final-review-sends-fixes-to-developer 1.3): a rejection they back needs no disputed
  // obligation, and each becomes a failed entry the developer fixes. Read by the ledger rule
  // (`ledgerContextOf`) and the failed list; built by `functionalAreaReasons`.
  sendBackReasons?: SendBackReason[];
}

export type CrReviewFinding =
  | { rule: 'completion_not_eligible'; assessment: CompletionAssessment }
  | { rule: 'rejected_without_issue' }
  | { rule: 'rejected_without_files' }
  | { rule: 'issue_file_outside_repo'; files: string[] }
  | { rule: 'approved_with_blocker'; descriptions: string[] }
  | { rule: 'approved_with_functional_area_findings'; findings: string[] };

// Every rule is asked; every finding is rendered; ONE denial carries them all
// (design-review-convergence 7.6).
export function crReviewGateReason(
  payload: SubmitReviewInput,
  ctx: CrReviewGateContext,
): string | null {
  return gateReasonOf(crReviewGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code (design-review-convergence 1.1).
export function crReviewGateFindings(
  payload: SubmitReviewInput,
  ctx: CrReviewGateContext,
): GateFinding[] {
  return gateFindingsOf(allFindings(GATE_RULES, payload, ctx), renderCrReviewFinding);
}

type Rule = (payload: SubmitReviewInput, ctx: CrReviewGateContext) => CrReviewFinding | null;

// R1 — a rejection at the merge gate names its blockers, and the files they are about
// (final-review-sends-fixes-to-developer 1.1): the developer's fix is bounded by those files, so a
// "no" with nothing in `issues`, or with issues about no file, leaves the fix unbounded. A
// rejection the last phase commit's functional area findings back needs no file of its own: each
// finding names its files (R3). Neither does a person's one-click verdict: its files are the ones
// its text names, and a text that names none sends an unbounded fix rather than being refused
// after the person clicked.
const rejectionRule: Rule = (payload, ctx) => {
  if (payload.decision !== 'rejected') return null;
  if ((ctx.completionReasons?.length ?? 0) > 0) return null;
  if (payload.issues.length === 0) return { rule: 'rejected_without_issue' };
  if (ctx.submittedBy === 'person') return null;
  if (payload.issues.some((issue) => issue.files.length > 0)) return null;
  return functionalAreaFindingsOf(ctx).length > 0 ? null : { rule: 'rejected_without_files' };
};

// R1b — an issue's file is a repository path: the contract's `normalise` made every path it could
// read one; what is left is absolute or climbs out of the repository, and bounds no fix.
const issueFilesRule: Rule = (payload) => {
  const outside = payload.issues.flatMap((issue) =>
    issue.files.filter((file) => parseLocator(file).path === null),
  );
  return outside.length === 0 ? null : { rule: 'issue_file_outside_repo', files: outside };
};

// R2 — an approval carrying a blocker is a rejection written in the wrong
// box. The severity block tells this reviewer that `blocker` means shipping
// it causes a defect; approving anyway says the opposite in the same breath.
const blockerRule: Rule = (payload) => {
  if (payload.decision !== 'approved') return null;
  const blockers = payload.issues.filter((issue) => issue.severity === 'blocker');
  return blockers.length > 0
    ? {
        rule: 'approved_with_blocker',
        descriptions: blockers.map((issue) => issue.description.join(' ')),
      }
    : null;
};

// R3 (15-functional-domain-gates) — the change the PR would carry fails the functional area list's
// pre-PR rules, which the last phase commit recorded: approving it would ship a map out of step with
// the code. A rejection names them as issues (R1 already demands one).
const functionalAreaRule: Rule = (payload, ctx) => {
  if (payload.decision !== 'approved') return null;
  const findings = functionalAreaFindingsOf(ctx);
  return findings.length === 0
    ? null
    : {
        rule: 'approved_with_functional_area_findings',
        findings: findings.map((finding) => `${finding.rule}: ${finding.message}`),
      };
};

const completionRule: Rule = (payload, ctx) => {
  const assessment = [
    ctx.planCompletion,
    ctx.requirementCompletion,
    ctx.scopeCompletion,
    ctx.verificationCompletion,
    ctx.recordedCompletion,
  ].find((entry) => entry?.eligible === false);
  return payload.decision === 'approved' && assessment != null
    ? { rule: 'completion_not_eligible', assessment }
    : null;
};

const GATE_RULES: Rule[] = [
  rejectionRule,
  issueFilesRule,
  blockerRule,
  functionalAreaRule,
  completionRule,
];

// The obligation id a functional area finding goes by as a send-back reason: `functional-area:<rule>`.
export const FUNCTIONAL_AREA_OBLIGATION_PREFIX = 'functional-area:';

// The developer's level's doer fixes them (the final gate's producer, `step-tables.ts`): with
// `write_functional_area`, `add_touched_functional_area` or `settle_functional_area` (an entry no
// code lands in), or by moving the code.
const FUNCTIONAL_AREA_FIXER = developerLevel.doer;

/**
 * The newest check's before-PR findings as send-back reasons: one per finding, its id
 * `functional-area:<rule>`, its files those it names — an off-list finding's paths; every other
 * rule is about the list itself, so the central functional area list.
 */
export function functionalAreaReasons(
  check: Pick<NonNullable<CrReviewGateContext['functionalAreaCheck']>, 'beforePr'> | null,
): SendBackReason[] {
  return (check?.beforePr ?? []).map((finding) => ({
    obligationId: `${FUNCTIONAL_AREA_OBLIGATION_PREFIX}${finding.rule}`,
    producer: FUNCTIONAL_AREA_FIXER,
    ...functionalAreaRemedy(finding),
  }));
}

// The before-PR findings of the newest functional area check (`functionalAreaCheck`); none when
// no check was recorded.
export function functionalAreaFindingsOf(
  ctx: Pick<CrReviewGateContext, 'functionalAreaCheck'>,
): NonNullable<CrReviewGateContext['functionalAreaCheck']>['beforePr'] {
  return ctx.functionalAreaCheck?.beforePr ?? [];
}

export function renderCrReviewFinding(finding: CrReviewFinding): string {
  switch (finding.rule) {
    case 'completion_not_eligible': {
      const actions = finding.assessment.unresolved
        .map(
          (action) =>
            `${action.conditionId}: ${action.evidence?.reason ?? action.reasonId} (${action.owner.capability})`,
        )
        .join('; ');
      return `This change has unresolved mandatory completion conditions: ${actions}. Retain the source facts and use their owning bounded correction before approval.`;
    }
    case 'rejected_without_issue': {
      return `A rejection at the merge gate needs at least one entry in 'issues' — this one has none, so nobody can tell what to fix. List each blocker at its honest severity, then re-submit. If nothing is actually wrong, the decision is 'approved'.`;
    }
    case 'rejected_without_files': {
      return `A rejection sends the developer a fix bounded by the files its issues name — none of these issues names a file in 'files', so the fix would have no bound. Give each blocker the repository files it is about ('path' or 'path:line'), then re-submit.`;
    }
    case 'issue_file_outside_repo': {
      return `These issue files are not repository paths: ${finding.files.join(', ')}. Name each file relative to the repository root ('src/a.ts' or 'src/a.ts:12'), then re-submit.`;
    }
    case 'approved_with_functional_area_findings': {
      return `The change carries functional area findings the last commit recorded: ${finding.findings.join(' / ')}. Approving it would ship a code map out of step with the code. Return 'rejected' — it needs no disputed obligation — with a blocker issue for each, its obligationId \`${FUNCTIONAL_AREA_OBLIGATION_PREFIX}<rule>\`, so the developer fixes them, then re-submit.`;
    }
    case 'approved_with_blocker': {
      return `This approval carries blocker-severity issue(s): ${finding.descriptions.join(' / ')}. A blocker means shipping the change causes a defect, so approving it says two opposite things. Either lower the severity to what you actually mean, or return 'rejected', then re-submit.`;
    }
  }
}
