// The rules each proposed change request meets by itself
// (_plans/initiatives-and-epics/detailed-design-stage2.md, chunk 4e, "The
// gate" → "Per proposed CR"). They are today's intake rules, reused from
// `core/intake/assessment/gate.ts` and run on each change request against its
// own repository: its code map's areas, its pinned checkout's files. A
// proposed change request is exactly what a CR receives, so the rules that
// judged one assessment judge it unchanged.
//
// Not reused here: `decisions-superset` and `asked-accounted` read the
// session, which one conversation shares across every change request (they
// are the proposal's rules, in `proposal.ts`); `rid-stable` compares a CR's
// submit with its earlier one, which a proposal version does not have.

import type {
  AssessmentRequirement,
  Proposal,
  ProposedChangeRequest,
  SubmitAssessmentInput,
} from '@rogo/api-schemas';

import type { Listing } from '../../../../shared/core/domain/citation/index.js';
import type {
  GateFinding as AssessmentFinding,
  GateContext as AssessmentGateContext,
  GateRule as AssessmentRule,
} from '../../intake/assessment/gate.js';
import { GATE_RULES, renderGateFinding } from '../../intake/assessment/gate.js';
import { lintRequirements } from '../../intake/assessment/lint.js';
import { AssessmentSessionState } from '../../intake/assessment/state.js';

import type { GateFinding, GateRule, IntakeGateContext } from './rules.js';

// Judged on the whole change request: the areas, and the requirement ids
// (a duplicate needs every requirement in view), and the citations (the rule
// already reports every missing one).
const WHOLE = ['areas', 'rid-form', 'citations'] as const;
// Judged one requirement at a time, because the rule stops at the first
// requirement it finds fault with.
const PER_REQUIREMENT = ['acceptance-criteria'] as const;

function assessmentRule(name: string): AssessmentRule {
  const found = GATE_RULES.find((rule) => rule.name === name);
  // A renamed rule in today's gate must fail here loudly, not skip silently.
  if (found === undefined) throw new Error(`Today's intake gate has no rule named ${name}.`);
  return found;
}

// The change request as the assessment the CR will receive: only the parts
// the reused rules read matter, the rest is filled from the proposal.
function assessmentView(
  proposal: Proposal,
  cr: ProposedChangeRequest,
  requirements: AssessmentRequirement[],
): SubmitAssessmentInput {
  return {
    request: { restated: proposal.understood, kind: cr.kind ?? 'change' },
    verdict: { outcome: 'proceed', reason: proposal.verdict.reason },
    requirements,
    smells: cr.smells,
    decisions: proposal.decisions,
    scope: cr.scope,
    areas: cr.areas,
    constraints: cr.constraints,
    openQuestions: cr.openQuestions,
  };
}

// The findings of today's rules end in their own "then re-submit"; the
// proposal's message says it once, at its end.
function withoutResubmit(message: string): string {
  return message.replace(/,? then re-submit\.$/, '.');
}

function toFinding(where: string, finding: AssessmentFinding): GateFinding {
  const rule = finding.rule === 'lint' ? `lint_${finding.finding.code}` : finding.rule;
  return { where, rule, message: withoutResubmit(renderGateFinding(finding)) };
}

function findingsOf(
  proposal: Proposal,
  cr: ProposedChangeRequest,
  ctx: IntakeGateContext,
): GateFinding[] {
  const contextFor = (requirements: AssessmentRequirement[]): AssessmentGateContext => ({
    payload: assessmentView(proposal, cr, requirements),
    // A fresh state: nothing recorded, no earlier submit, so the rules that
    // read it pass and the ones reused here judge the payload alone.
    state: new AssessmentSessionState(),
    knownAreaIds: ctx.knownAreaIds.get(cr.repositoryId),
    listing: ctx.listings.get(cr.repositoryId),
  });
  const whole = contextFor(cr.requirements);
  const found: (AssessmentFinding | null)[] = [
    ...WHOLE.map((name) => assessmentRule(name).check(whole)),
    ...cr.requirements.flatMap((requirement) =>
      PER_REQUIREMENT.map((name) => assessmentRule(name).check(contextFor([requirement]))),
    ),
    // Today's lint rule reports its first finding; its lint returns them all.
    ...lintRequirements(cr.requirements).map((finding) => ({ rule: 'lint' as const, finding })),
  ];
  return found
    .filter((finding): finding is AssessmentFinding => finding !== null)
    .map((finding) => toFinding(cr.key, finding));
}

export function needsFindings(
  proposal: Proposal,
  cr: ProposedChangeRequest,
  needs: AssessmentRequirement[],
): string[] {
  const contextFor = (requirements: AssessmentRequirement[]): AssessmentGateContext => ({
    payload: assessmentView(proposal, cr, requirements),
    state: new AssessmentSessionState(),
  });
  const found: (AssessmentFinding | null)[] = [
    assessmentRule('rid-form').check(contextFor(needs)),
    ...needs.flatMap((need) =>
      PER_REQUIREMENT.map((name) => assessmentRule(name).check(contextFor([need]))),
    ),
    ...lintRequirements(needs).map((finding) => ({ rule: 'lint' as const, finding })),
  ];
  return found
    .filter((finding): finding is AssessmentFinding => finding !== null)
    .map((finding) => toFinding(cr.key, finding).message);
}

export const perChangeRequestRules: GateRule = (proposal, ctx) =>
  proposal.changeRequests.flatMap((cr) => findingsOf(proposal, cr, ctx));

// The citations of a set that do not exist in a checkout, by today's citation
// rule: what the citation reader says each names (`path`, `path:line`,
// `path#Section`), looked up in the checkout's typed listing — a path outside
// the repository, or none at all, is missing; a path the listing cannot tell
// about (null, an unwalked directory) is not. Empty when there is no checkout
// (no listing at all). For a kind's own citations (a Bug's cause), which are
// claims about the code as it is today, as a `currentBehavior` citation is.
export function missingCitations(citations: readonly string[], listing?: Listing | null): string[] {
  if (listing === undefined || citations.length === 0) return [];
  const requirements = citations.map(
    (citation, index): AssessmentRequirement => ({
      id: `R${String(index + 1)}`,
      title: 'A cited claim',
      type: 'functional',
      statement: ['A claim about the code as it is.'],
      acceptanceCriteria: [
        { id: `R${String(index + 1)}-AC1`, criterion: 'The claim holds.', shape: 'example' },
      ],
      currentBehavior: { description: 'A claim about the code as it is.', citation },
    }),
  );
  const finding = assessmentRule('citations').check({
    payload: {
      request: { restated: ['A cited claim.'], kind: 'change' },
      verdict: { outcome: 'proceed', reason: ['A cited claim.'] },
      requirements,
      smells: [],
      decisions: [],
      scope: { in: ['A cited claim.'], out: [] },
      areas: [{ area: 'unmapped', role: 'primary', reason: 'Only the citations are judged.' }],
      constraints: [],
      openQuestions: [],
    },
    state: new AssessmentSessionState(),
    listing,
  });
  return finding?.rule === 'citation_missing' ? finding.citations : [];
}
