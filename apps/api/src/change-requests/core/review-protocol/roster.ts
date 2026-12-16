// Who reviews this round at a gate, and what each one owns — the reviewer
// roster every gate with more than one validator shows its reviewers
// (design-review-convergence 8.6; 6.1 was design review's instance, and its
// renderer in `activities/design-review/roster.ts` builds on this module).
//
// The roster is computed, never asserted:
//
//   - WHICH validators the gate names at this level comes from the run's exact
//     recorded gate. Standalone callers may explicitly use the code defaults;
//   - the level is the one the gate told (`stepParameters.assuranceLevel`);
//   - a CHECK (`classifyValidator` → verifier: `local_verification`) is listed
//     apart from the reviewers — it runs before them, and they start only once
//     every check passed (`verifyThenReview`);
//   - a panel seat is what the run's agent context says (`PromptBriefRun.panel`).
//
// Rendered through each review contract's `promptBrief`, keyed on the contract,
// never by branching on the activity type: the activity type only marks which
// row is "you". A gate with one validator and no panel renders nothing — there
// is nobody else to name.
//
// Pure: no ports, no clock.

import { parseMemberStepId, parsePhaseStepId, parseStepKey } from '../deliverables/layout.js';
import type { AssuranceLevel } from '../domain/assurance-level.js';
import { toldAssuranceLevel } from '../domain/assurance-level.js';
import type { DefinitionSnapshot } from '../domain/definition-snapshot.js';
import { classifyValidator } from '../domain/false-success-guard.js';
import {
  type GateDoers,
  type NamedPriorOutputDirective,
  namedPriorOutputDirectives,
  type PriorOutputDirective,
} from '../domain/prior-output.js';
import { CHECK_SCOPE, reviewerScope } from '../domain/reviewer-scope.js';
import type { GateCycleStepConfig, WorkflowStepRow } from '../domain/workflow.js';
import { buildDefaultDefinition } from '../pipeline/CodeWorkflowDefinitionService.js';
import { reviewedSidesOfGate } from '../pipeline/legacy-row-declarations.js';
import { retiredGateValidators } from '../pipeline/step-tables.js';
import type { PromptBriefPanelSeat, PromptBriefRun } from '../structured-contract/contract.js';

// ── the gate, the level, the validators ──────────────────────────────────────

// Every gate of the default definitions, read once. The phase's gates come first: `developer`
// produces two gates (the phase's code review and the CR's final review, step 9) and
// `local_verification` checks under both, so a standalone caller with no step key — which cannot
// say which it means — keeps the phase gate it always got. A run with a step key never reads
// this; it reads its own gate.
let gates: readonly GateCycleStepConfig[] | null = null;

function defaultGates(): readonly GateCycleStepConfig[] {
  gates ??= (['phase', 'cr'] as const).flatMap((kind) =>
    buildDefaultDefinition(kind).steps.flatMap((step) =>
      step.kind === 'gate_cycle' ? [step.config] : [],
    ),
  );
  return gates;
}

// A frozen gate's own lists retain any retired reviewer that actually ran. Only standalone
// default callers include the global retired aliases; they never add peers to a CR's roster.
function namesAnywhere(
  cfg: GateCycleStepConfig,
  activityType: string,
  includeRetired = false,
): boolean {
  const byLevel = cfg.validatorsByLevel;
  const lists =
    byLevel === undefined ? [cfg.validatorActivityTypes] : [byLevel[1], byLevel[2], byLevel[3]];
  const retired = includeRetired
    ? ([1, 2, 3] as const).map((level) => retiredGateValidators(cfg.producerActivityType, level))
    : [];
  return [...lists, ...retired].some((list) => list.includes(activityType));
}

// The gate whose validators include this activity type. Every reviewer reviews
// under exactly one gate; an activity type no gate names has no roster. A
// retired reviewer finds only the gate its recorded definition names.
export function gateNaming(
  activityType: string,
  definition?: DefinitionSnapshot | null,
  stepKey?: string,
): GateCycleStepConfig | null {
  if (definition === null) return null;
  if (definition === undefined)
    return defaultGates().find((cfg) => namesAnywhere(cfg, activityType, true)) ?? null;
  const rows = rowsForRun(definition, activityType, stepKey);
  const gates = rows.filter(
    (row) => row.kind === 'gate_cycle' && namesAnywhere(row.config, activityType),
  );
  return gates.length === 1 && gates[0]?.kind === 'gate_cycle' ? gates[0].config : null;
}

/**
 * The two sides of the gate `activityType` reviews under, as a role-relative `prior_output`
 * directive reads them (plan-review-on-the-shared-doer-reviewer-base 5.2): the gate's producer —
 * the delivery under review — and the doers its level builds on, off its frozen row (a row frozen
 * before it carried them: the legacy answers, `pipeline/legacy-row-declarations.ts`). The run's own
 * recorded definition when given; the default tables without one (`undefined`). Null where the
 * activity reviews under no gate (or the definition is unavailable, `null`).
 */
export function gateDoersOf(
  activityType: string,
  definition?: DefinitionSnapshot | null,
  stepKey?: string,
): GateDoers | null {
  const gate = gateNaming(activityType, definition, stepKey);
  if (gate === null) return null;
  return reviewedSidesOfGate(gate);
}

/**
 * The named directives a declared `prior_output` directive of `activityType` stands for: itself,
 * or — for one on a side of its gate (`of`) — one per activity type `gateDoersOf` puts there.
 */
export function priorOutputDirectivesAt(
  directive: PriorOutputDirective,
  activityType: string,
  definition?: DefinitionSnapshot | null,
): NamedPriorOutputDirective[] {
  const gate = directive.of === undefined ? null : gateDoersOf(activityType, definition);
  return namedPriorOutputDirectives(directive, gate);
}

// The gate whose PRODUCER is this activity type and that some other type
// reviews — the gate a doer's delivery goes to next (8.8's "ready for
// review?"). Null for an activity no gate reviews, for a gate whose producer is
// its own reviewer (the final review's inert producer in a definition frozen
// before it sent fixes to the developer), and — without a step key — for a
// producer of two gates (`developer`: the phase's code review and the final
// review), which only the run's step key tells apart.
export function gateProducedBy(
  activityType: string,
  definition?: DefinitionSnapshot | null,
  stepKey?: string,
): GateCycleStepConfig | null {
  if (definition === null) return null;
  if (definition === undefined)
    return (
      defaultGates().find(
        (cfg) =>
          cfg.producerActivityType === activityType && !namesAnywhere(cfg, activityType, true),
      ) ?? null
    );
  const rows = rowsForRun(definition, activityType, stepKey, true);
  const gates = rows.filter(
    (row) =>
      row.kind === 'gate_cycle' &&
      row.config.producerActivityType === activityType &&
      !namesAnywhere(row.config, activityType),
  );
  return gates.length === 1 && gates[0]?.kind === 'gate_cycle' ? gates[0].config : null;
}

// A run's exact gate, or the gate immediately after its opening producer. Without a step key,
// a standalone caller may identify a unique gate in its explicitly supplied definition.
function rowsForRun(
  definition: DefinitionSnapshot,
  activityType: string,
  key: string | undefined,
  producer = false,
): readonly WorkflowStepRow[] {
  if (key === undefined) return [...definition.cr.steps, ...definition.phase.steps];
  const parsed = parseStepKey(key);
  if (parsed === null) return [];
  const id = parseMemberStepId(parsed.stepId)?.stepId ?? parsed.stepId;
  const suffix = `--${activityType}`;
  if (!id.endsWith(suffix)) return [];
  const bare = id.slice(0, -suffix.length);
  const phase = parsePhaseStepId(bare);
  const rows = phase === null ? definition.cr.steps : definition.phase.steps;
  const row = rows.find((candidate) => candidate.id === (phase?.stepId ?? bare));
  if (row === undefined) return [];
  if (row.kind === 'gate_cycle') return [row];
  if (!producer || row.kind !== 'activity' || row.activityType !== activityType) return [];
  return rows.filter((candidate) => candidate.stepIndex === row.stepIndex + 1);
}

// The gate's validators at `level` — spelled out like the workflow's
// `validatorsFor`. A gate with no per-level selection names the same list at
// every level.
export function validatorsAt(cfg: GateCycleStepConfig, level: AssuranceLevel): readonly string[] {
  const byLevel = cfg.validatorsByLevel;
  if (byLevel === undefined) return cfg.validatorActivityTypes;
  if (level === 1) return byLevel[1];
  if (level === 2) return byLevel[2];
  return byLevel[3];
}

// The level a run was told; failing that, the lowest level whose validators
// include it — a reviewer that runs at all runs at some level its gate names it
// for, and the lowest is the one with the fewest others beside it.
export function rosterLevel(cfg: GateCycleStepConfig, run: PromptBriefRun): AssuranceLevel | null {
  const told = toldAssuranceLevel(run.stepParameters);
  if (told !== null) return told;
  if (cfg.validatorsByLevel === undefined) return null;
  const levels: AssuranceLevel[] = [1, 2, 3];
  return levels.find((level) => validatorsAt(cfg, level).includes(run.activityType)) ?? null;
}

// The validators the gate names for this run's round.
export function validatorsFor(
  cfg: GateCycleStepConfig,
  level: AssuranceLevel | null,
): readonly string[] {
  return level === null ? cfg.validatorActivityTypes : validatorsAt(cfg, level);
}

// ── the roster ───────────────────────────────────────────────────────────────

export interface ReviewRosterReviewer {
  activityType: string;
  scope: string;
  // The row this run is.
  you: boolean;
}

export interface ReviewRosterCheck {
  activityType: string;
  name: string;
  scope: string;
}

export interface ReviewRoster {
  // The gate's label, when it has one ("Code review").
  gate: string | null;
  // The level the gate told; null when it told none and the gate names one list.
  level: AssuranceLevel | null;
  // The reviewers that read the work this round, in the table's order.
  reviewers: ReviewRosterReviewer[];
  // The checks that run before them.
  checks: ReviewRosterCheck[];
  // This run's panel seat, when it holds one.
  panel: PromptBriefPanelSeat | null;
}

// A reviewer type with no line in `REVIEWER_SCOPE` still gets a row — the spec
// pins that none of the default tables' validators lacks one.
const NO_SCOPE_RECORDED = "its own prompt's ground (no scope line is recorded for it)";

// Who runs this round at the gate naming `run.activityType`. Null only when no
// gate names it.
export function reviewRoster(run: PromptBriefRun): ReviewRoster | null {
  const gate = gateNaming(run.activityType, run.definition, run.stepKey);
  if (gate === null) return null;
  const level = rosterLevel(gate, run);
  const reviewers: ReviewRosterReviewer[] = [];
  const checks: ReviewRosterCheck[] = [];
  for (const activityType of validatorsFor(gate, level)) {
    const check = CHECK_SCOPE.get(activityType);
    if (check !== undefined || classifyValidator(activityType) === 'verifier') {
      checks.push({
        activityType,
        name: check?.name ?? activityType,
        scope: check?.scope ?? NO_SCOPE_RECORDED,
      });
      continue;
    }
    const scope = reviewerScope(activityType) ?? NO_SCOPE_RECORDED;
    reviewers.push({ activityType, scope, you: activityType === run.activityType });
  }
  return { gate: gate.label ?? null, level, reviewers, checks, panel: run.panel ?? null };
}

// ── rendering ────────────────────────────────────────────────────────────────

function reviewerLine(reviewer: ReviewRosterReviewer): string {
  const you = reviewer.you ? ' (you)' : '';
  return `- \`${reviewer.activityType}\`${you} — owns ${reviewer.scope}.`;
}

function introLine(roster: ReviewRoster, subject: string, at: string): string {
  if (roster.reviewers.length === 1 && roster.panel !== null) {
    return `${subject} is reviewed${at} by one reviewer, listed under **Running**, sitting as a panel (below). No other reviewer reads it this round, so every concern in its scope is the panel's.`;
  }
  if (roster.reviewers.length === 1) {
    return `${subject} is reviewed${at} by one reviewer only, listed under **Running**. No other reviewer reads it this round, so every concern in its scope is that reviewer's.`;
  }
  return `${subject} is reviewed${at} by the reviewers listed under **Running**, in parallel, each on its own. Each owns the scope written beside it. A finding inside another running reviewer's scope is theirs — leave it to them, unless seeing it takes something only your read found; then raise it and say why they would miss it.`;
}

function checksLines(checks: readonly ReviewRosterCheck[]): string[] {
  if (checks.length === 0) return [];
  return [
    '',
    '**Checks:** these are not reviewers. They run before any reviewer starts, and the reviewers run only once every check passed; the `## Gate history` section of your message says what they reported. What the checks run is theirs — yours is what reading the change finds.',
    ...checks.map(
      (check) => `- checks: ${check.name} (\`${check.activityType}\`) — ${check.scope}.`,
    ),
  ];
}

// The panel paragraph a panel run is shown; null for a single agent's run. The
// design roster appends it too. `othersRunning`: whether reviewers other than
// this one's type run this round — only then is there another scope to keep.
export function renderPanelSeat(
  activityType: string,
  panel: PromptBriefPanelSeat | null | undefined,
  othersRunning: boolean,
): string | null {
  if (panel === null || panel === undefined) return null;
  if (panel.role === 'member') {
    return `**Panel:** you are one of the panel members on \`${activityType}\` (seat \`${panel.key}\`). Each member reviews on its own, with the same scope; a consolidator merges the members' verdicts into the one verdict the gate reads.`;
  }
  const keys = panel.memberKeys.map((key) => `\`${key}\``).join(', ');
  const theirs = othersRunning
    ? " A finding inside another running reviewer's scope stays theirs in the merge too."
    : '';
  return `**Panel:** you are the consolidator on \`${activityType}\`: you merge the verdicts of ${String(panel.memberKeys.length)} panel members (${keys}) into the one verdict the gate reads.${theirs}`;
}

// The roster as the reviewer's message shows it. `subject` names the work under
// review as the sentence opens ("This plan", "This phase's code"). Null when no
// gate names the run's activity type, or when the gate runs one validator and
// the run holds no panel seat — then there is nobody else to name.
export function renderReviewRoster(run: PromptBriefRun, subject: string): string | null {
  const roster = reviewRoster(run);
  if (roster === null) return null;
  const validators = roster.reviewers.length + roster.checks.length;
  if (validators <= 1 && roster.panel === null) return null;
  if (roster.reviewers.length === 0) return null;
  const at = roster.level === null ? '' : ` at assurance level ${String(roster.level)}`;
  const lines = [
    '## Reviewers this round',
    '',
    introLine(roster, subject, at),
    '',
    '**Running:**',
    ...roster.reviewers.map((reviewer) => reviewerLine(reviewer)),
    ...checksLines(roster.checks),
  ];
  const seat = renderPanelSeat(run.activityType, roster.panel, roster.reviewers.length > 1);
  if (seat !== null) lines.push('', seat);
  return lines.join('\n');
}

// A contract's brief made of sections, each optional: joined with a blank line,
// null when every one is null.
export function joinBriefSections(sections: readonly (string | null)[]): string | null {
  const present = sections.filter((section): section is string => section !== null);
  return present.length === 0 ? null : present.join('\n\n');
}
