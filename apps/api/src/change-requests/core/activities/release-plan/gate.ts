// The `submit_release_plan` gate — the rules a schema cannot express, as an
// ordered list of pure checks.
//
// Same shape as its siblings (`activities/planning-triage/gate.ts`): each
// rule returns a typed FINDING (data, unit-testable) and one edge function
// renders it into the corrective deny voice the model self-repairs from.
// Nothing here touches I/O — every fact the rules read was assembled into the
// gate context before the run.
//
// The planner slices (_plans/mvp-rework/08-planner.md): the rules below hold
// each phase to what a developer can pick up — files that exist, steps that
// name them, an ordering that runs one way, requirements that exist.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { collapseWhitespace, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { Listing } from '../../../../shared/core/domain/citation/index.js';
import {
  SPEC_PATH_CHARACTERS,
  type SpecPathProblem,
  specPathProblem,
} from '../../../../shared/core/domain/spec-path.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../../shared/core/domain/spec-patterns.js';
import {
  checkResultsOf,
  checkStep,
  type GateStep,
  gateCheckIds,
  levelGateSteps,
  ruleStep,
  stepFindings,
} from '../../doer-reviewer/gate-steps.js';
import { type RecordedCheck, recordedChecksOf } from '../../doer-reviewer/recorded-checks.js';
import type { RequiredVerificationFact } from '../../domain/required-verification-facts.js';
import { CHECKS_THE_ENGINE_RUNS, checkOf } from '../../levels/checks.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';
import type {
  TraceContext,
  TraceFinding,
  TraceReference,
} from '../../structured-contract/checks/trace.js';
import {
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import type { ReviewCondition } from '../../structured-contract/index.js';
import type { DecisionSpecEdit } from '../test-determination/decision.js';
import type { BeyondCodeEntry, BeyondCodeSource } from './beyond-code.js';
import { beyondCodeSourceName, capitalised } from './beyond-code.js';
import type { PlanLocatorFinding } from './checks/locator-resolve.js';
import type { DesignComponent, DesignFile, PlannerMode } from './design-files.js';
import {
  classifyDoneMeansEntries,
  DONE_MEANS_REASON_TEXT,
  type DoneMeansReason,
} from './done-means.js';
import type {
  FunctionalAreaPlanContext,
  FunctionalAreaPlanFinding,
} from './functional-area-rules.js';
import { renderFunctionalAreaPlanFinding } from './functional-area-rules.js';
import { plannerLevel } from './level.js';
import type { PhaseRuleFinding } from './phase-rules.js';
import {
  afterForwardFinding,
  isLegacyRevise,
  PHASE_RULES,
  renderPhaseRuleFinding,
} from './phase-rules.js';
import type { ReleasePlanPhase, SubmitReleasePlanInput } from './schema.js';

export interface ReleasePlanGateContext extends FunctionalAreaPlanContext {
  // The requirement universe (intake R-ids + design-derived D-ids), for
  // checking that a phase does not justify itself with an invented id.
  requirementIds: string[];
  // TOLD that a detailed design ran (_plans/mvp-rework/08-planner.md): the step's
  // `parameters.detailedDesign`, or its revise base's. Then every design file lands in a phase,
  // a phase path off the list needs its reason, and the work beyond code is the detailed
  // design's. Untold — only a frozen pre-08 table — none of that: the triage's list, no
  // placement rule.
  detailedDesignTold: boolean;
  // What this run builds on (`design-files.ts`, design-levels-adoption 9.2): the detailed design
  // (`detailedDesignTold`), the high-level design alone — told the table skipped the detailed
  // design at the triage's depth — or the planning triage. Absent: read from `detailedDesignTold`.
  plannerMode?: PlannerMode;
  // The detailed design's files, each once (`design-files.ts`); empty when none ran.
  designFiles: DesignFile[];
  // The high-level design's components, each once, when no detailed design ran (`solution_design`
  // mode): every one lands in a phase's `components`. Empty otherwise.
  designComponents?: DesignComponent[];
  // The work beyond code a phase may carry, numbered BC1… (`beyond-code.ts`): the detailed
  // design's non-file list when told, the planning triage's otherwise. The list the planner's
  // message shows, the ids `normalise` expands, the only entries a phase may carry, and every one
  // lands in a phase.
  beyondCodeList: BeyondCodeEntry[];
  // Where `beyondCodeList` came from, for the deny voice.
  beyondCodeSource: BeyondCodeSource;
  // Ids in the high-level design's risk register; empty when it recorded none.
  riskIds: string[];
  // The `checkAt: planning` conditions of the design's and the detailed design's reviewers, each id
  // qualified by its reviewer's activity type (`design_review_l1:cond-1`): ids are free-form per
  // reviewer, so the same `cond-1` from two gates is two conditions.
  planningConditions: ReviewCondition[];
  // The compiled code map (as `developer/contract.ts` compiles it): which planned paths sit under
  // a `rigor: full` folder, for `stricter_review_unsupported` (06). `format: 'none'` — no map —
  // skips that rule; 15's area rules read the same field.
  areaIndex?: CompiledAreaIndex;
  // The worktree's typed listing, taken before the run (`snapshotWorktree`): whether a path
  // declared `existing` is there. Null when it could not be taken, and the file rule refuses
  // nothing on it — "we failed to look" is not evidence a path is invented.
  listing: Listing | null;
  // The CR docs dir, repo-relative (`_rogo/change-requests/CR-<n>-<slug>`): where the
  // plan file this submit renders lands, so the ledger can count it as citable
  // (`answersObligations.citablePaths`). Absent: it is not.
  crDocsDirRel?: string;
  // The delivered `_rogo` document profile + what the conformance rule needs
  // to judge rows against it (doc-catalog Phase 5). Its `pathExists` is the
  // TRI-STATE variant — null means "not checked", never "passed". The rows are judged by the
  // obligation ledger's rule, appended by the contract's `answersObligations`
  // (design-review-convergence 7.6) — no rule below reads it.
  documents: DocumentConformanceGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // A revise's base and failed list (obligation-list-review-and-scoped-revision 3.2), copied from
  // `GateContextInput.revise` — read by the merge and the scope rule (`revise-base.ts`).
  revise?: ReviseBase;
  // The repository's required verification scripts (developer-loop-speed-and-judge-convergence
  // 5.3), read from its settings with the names each goes by: a step's `doneMeans` naming one is
  // refused, as is one naming `check:all`. Absent or empty: only `check:all` is refused.
  requiredVerification?: readonly RequiredVerificationFact[];
  // The commands Rogo runs at the submit (`resolveVerificationCommands`), as `<file> <args…>`: a
  // doneMeans naming one in command form is refused (model-step-tools 8.1). Absent: none known.
  submitCommands?: readonly string[];
  // The repository's spec patterns (`settings.verification.specPatterns`, `spec-patterns.ts`): what
  // a step's `verifiedBy.specs` entry must match. Absent: the defaults.
  specPatterns?: readonly string[];
  specsRunAfterDelivery?: boolean;
  decisionSpecs?: readonly DecisionSpecEdit[];
}

export type ReleasePlanFinding =
  | { rule: 'phase_id_duplicate'; duplicated: string[] }
  | { rule: 'after_unknown'; phaseId: string; unknown: string[]; known: string[] }
  | { rule: 'after_self'; phaseId: string }
  | PhaseRuleFinding
  | { rule: 'design_file_unplaced'; paths: string[] }
  | { rule: 'design_component_unplaced'; keys: string[] }
  | { rule: 'decision_spec_unplaced'; paths: string[] }
  | { rule: 'decision_spec_off_manifest'; paths: string[] }
  | { rule: 'file_outside_design'; entries: { phaseId: string; paths: string[] }[] }
  | { rule: 'satisfies_unknown'; phaseId: string; unknown: string[]; known: string[] }
  | { rule: 'phase_without_files'; phaseId: string }
  | { rule: 'risk_unknown'; phaseId: string; unknown: string[]; known: string[] }
  | { rule: 'condition_unplaced'; unplaced: string[] }
  | { rule: 'condition_phantom'; phaseId: string; unknown: string[]; known: string[] }
  // R8: `planner.locator-resolve` (`checks/locator-resolve.ts`).
  | PlanLocatorFinding
  | {
      rule: 'beyond_code_unlisted';
      phaseId: string;
      unlisted: string[];
      listed: BeyondCodeEntry[];
      source: BeyondCodeSource;
    }
  | { rule: 'beyond_code_unplaced'; ids: string[]; source: BeyondCodeSource }
  | { rule: 'steps_empty'; phaseId: string }
  | { rule: 'step_id_duplicate'; phaseId: string; duplicated: string[] }
  | { rule: 'step_file_unknown'; phaseId: string; stepId: string; paths: string[] }
  | { rule: 'file_unstepped'; phaseId: string; paths: string[] }
  | {
      rule: 'step_after_unknown';
      phaseId: string;
      stepId: string;
      unknown: string[];
      known: string[];
    }
  | { rule: 'step_after_cycle'; phaseId: string; cycle: string[] }
  | { rule: 'done_means_empty'; phaseId: string; stepId: string }
  | {
      rule: 'outside_developer_done_means';
      steps: {
        phaseId: string;
        stepId: string;
        names: string[];
        reasons: { reason: DoneMeansReason; names: string[] }[];
      }[];
      required: readonly RequiredVerificationFact[];
    }
  | {
      rule: 'verified_by_without_verification';
      entries: { phaseId: string; stepId: string; specs: string[] }[];
    }
  | {
      rule: 'verified_by_spec_invalid';
      entries: { phaseId: string; stepId: string; path: string; problem: SpecPathProblem }[];
      patterns: readonly string[];
    }
  | FunctionalAreaPlanFinding
  // `design.trace` (`structured-contract/checks/trace.ts`) — advisory: recorded, never a refusal.
  | TraceFinding;

// Every rule is asked; every finding is rendered; ONE denial carries them all
// (design-review-convergence 7.6): a gate that stopped at the first failing rule cost the
// planner one resubmit per rule.
export function releasePlanGateReason(
  payload: SubmitReleasePlanInput,
  ctx: ReleasePlanGateContext,
): string | null {
  return gateReasonOf(releasePlanGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code (design-review-convergence 1.1).
export function releasePlanGateFindings(
  payload: SubmitReleasePlanInput,
  ctx: ReleasePlanGateContext,
): GateFinding[] {
  return gateFindingsOf(stepFindings(GATE_STEPS, payload, ctx), renderReleasePlanFinding);
}

type Rule = (
  payload: SubmitReleasePlanInput,
  ctx: ReleasePlanGateContext,
) => ReleasePlanFinding | null;

// No summary-length rule. The summary is display prose: the plan file's one-string
// summary holds 500 characters, and `submissionToPlanFile` cuts the joined list
// at the last entry or sentence that fits, with a marker, instead of the gate
// refusing it — CR-2's 502/500 cost a full regeneration (pipeline-efficiency
// #1c). The payload keeps every entry.

// R1 — ids are unique. Everything after this assumes a set.
const uniqueIdsRule: Rule = (payload) => {
  const seen = new Set<string>();
  const duplicated: string[] = [];
  for (const phase of payload.phases) {
    if (seen.has(phase.id)) duplicated.push(phase.id);
    seen.add(phase.id);
  }
  return duplicated.length > 0
    ? { rule: 'phase_id_duplicate', duplicated: [...new Set(duplicated)] }
    : null;
};

// R4 — the ordering must be an ordering: real targets, no phase following itself, and only
// phases above (06's `after_forward`, which makes a cycle impossible — `after_cycle` retired).
const orderingRule: Rule = (payload, ctx) => {
  const declared = payload.phases.map((p) => p.id);
  const known = new Set(declared);
  for (const phase of payload.phases) {
    if (phase.after.some((a) => a.phaseId === phase.id)) {
      return { rule: 'after_self', phaseId: phase.id };
    }
    const unknown = [...new Set(phase.after.map((a) => a.phaseId))].filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return { rule: 'after_unknown', phaseId: phase.id, unknown, known: declared };
    }
  }
  return afterForwardFinding(payload, ctx);
};

// R5 — every requirement a phase claims must exist. An empty universe skips:
// "we failed to look" is not evidence a phase invented its justification.
const satisfiesRule: Rule = (payload, ctx) => {
  if (ctx.requirementIds.length === 0) return null;
  const known = new Set(ctx.requirementIds);
  for (const phase of payload.phases) {
    const unknown = [...new Set(phase.satisfies)].filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return { rule: 'satisfies_unknown', phaseId: phase.id, unknown, known: ctx.requirementIds };
    }
  }
  return null;
};

// R7 — a phase names files. A phase is code a developer changes and a code
// review reads; work beyond code alone does not make one (pipeline-efficiency
// #4). CR-3's `closeout` — run the checks, walk the checklist, confirm the
// conditions — was kept alive with beyondCode lines the triage never had,
// though local verification runs the checks every phase and final review
// holds the conditions.
const phaseNamesFilesRule: Rule = (payload) => {
  const bare = payload.phases.find((phase) => phase.files.length === 0);
  return bare === undefined ? null : { rule: 'phase_without_files', phaseId: bare.id };
};

// R8 — every path is a repository path, and one declared `existing` exists:
// `planner.locator-resolve`, a registered check (`checks/locator-resolve.ts`).

// R18 — a phase carries only listed work beyond code (the detailed design's, or on a frozen
// pre-08 table the triage's), as the listed text. The planner picks entries by id and `normalise` writes
// the text, so on a submit an entry reaching here is one the list does not
// hold. A hand-written result.json never passes through `normalise`: an id
// there is refused too, so a stored plan never carries one.
const beyondCodeListedRule: Rule = (payload, ctx) => {
  const texts = new Set(ctx.beyondCodeList.map((entry) => entry.text));
  for (const phase of payload.phases) {
    const unlisted = [...new Set(phase.beyondCode.filter((entry) => !texts.has(entry)))];
    if (unlisted.length > 0) {
      return {
        rule: 'beyond_code_unlisted',
        phaseId: phase.id,
        unlisted,
        listed: ctx.beyondCodeList,
        source: ctx.beyondCodeSource,
      };
    }
  }
  return null;
};

// R9 — every listed entry of work beyond code lands in a phase (08: was "did any survive?").
// R18 already holds every carried entry to the list; which phase owns which is the planner's call.
const beyondCodeUnplacedRule: Rule = (payload, ctx) => {
  const carried = new Set(payload.phases.flatMap((phase) => phase.beyondCode));
  const unplaced = ctx.beyondCodeList.filter((entry) => !carried.has(entry.text));
  return unplaced.length > 0
    ? {
        rule: 'beyond_code_unplaced',
        ids: unplaced.map((entry) => entry.id),
        source: ctx.beyondCodeSource,
      }
    : null;
};

// P1 (08) — told, every file on the detailed design's list lands in some phase. The planner
// cannot edit the design, so the other direction is softer (`fileOutsideDesignRule`); this one
// is always refused. A design that listed no file asks nothing.
const designFileUnplacedRule: Rule = (payload, ctx) => {
  if (!ctx.detailedDesignTold) return null;
  const placed = new Set(
    payload.phases.flatMap((phase) =>
      phase.files.map((file) => normalizeRepoPath(file.path) ?? file.path),
    ),
  );
  const unplaced = ctx.designFiles.map((file) => file.path).filter((path) => !placed.has(path));
  return unplaced.length > 0 ? { rule: 'design_file_unplaced', paths: unplaced } : null;
};

const decisionSpecUnplacedRule: Rule = (payload, ctx) => {
  const placed = new Set(
    payload.phases.flatMap((phase) =>
      phase.files.map((file) => normalizeRepoPath(file.path) ?? file.path),
    ),
  );
  const paths = decisionSpecPaths(ctx).filter((path) => !placed.has(path));
  return paths.length > 0 ? { rule: 'decision_spec_unplaced', paths } : null;
};

const decisionSpecOffManifestRule: Rule = (payload, ctx) => {
  if (ctx.specsRunAfterDelivery !== true) return null;
  const patterns = ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS;
  const listed = new Set(
    payload.phases.flatMap((phase) =>
      phase.steps.flatMap((step) =>
        (step.verifiedBy?.specs ?? []).map((spec) => normalizeRepoPath(spec) ?? spec),
      ),
    ),
  );
  const paths = decisionSpecPaths(ctx).filter(
    (path) => specPathProblem(path, patterns) === null && !listed.has(path),
  );
  return paths.length > 0 ? { rule: 'decision_spec_off_manifest', paths } : null;
};

function decisionSpecPaths(ctx: Pick<ReleasePlanGateContext, 'decisionSpecs'>): string[] {
  return (ctx.decisionSpecs ?? []).map((spec) => spec.path);
}

// P1 at `minimal` (design-levels-adoption 9.2) — told the table skipped the detailed design, every
// component of the high-level design lands in some phase's `components`: the planner places the
// design it builds on, as P1 places the detailed design's files. It re-homes P1's refusal for the
// one design this mode has (principle 9's exception), so it refuses as P1 does. Which component a
// phase names that the design lacks is `design.trace`'s, advisory.
const designComponentUnplacedRule: Rule = (payload, ctx) => {
  if (modeOf(ctx) !== 'solution_design') return null;
  const placed = new Set(payload.phases.flatMap((phase) => phase.components ?? []));
  const keys = (ctx.designComponents ?? [])
    .map((component) => component.key)
    .filter((key) => !placed.has(key));
  return keys.length > 0 ? { rule: 'design_component_unplaced', keys } : null;
};

/** What the run builds on: told, or — a context built before the mode — the told flag alone. */
export function modeOf(
  ctx: Pick<ReleasePlanGateContext, 'plannerMode' | 'detailedDesignTold'>,
): PlannerMode {
  return ctx.plannerMode ?? (ctx.detailedDesignTold ? 'detailed_design' : 'planning_triage');
}

// P2 (08) — told, a phase path the detailed design did not list carries its
// `notInDesignReason`, which plan review reads. Refusing it outright would deadlock a planner
// that cannot edit the design.
const fileOutsideDesignRule: Rule = (payload, ctx) => {
  if (!ctx.detailedDesignTold) return null;
  const listed = new Set([...ctx.designFiles.map((file) => file.path), ...decisionSpecPaths(ctx)]);
  const entries = payload.phases.flatMap((phase) => {
    const paths = [
      ...new Set(
        phase.files
          .filter((file) => !listed.has(normalizeRepoPath(file.path) ?? file.path))
          .filter((file) => (file.notInDesignReason ?? '').trim() === '')
          .map((file) => file.path),
      ),
    ];
    return paths.length > 0 ? [{ phaseId: phase.id, paths }] : [];
  });
  return entries.length > 0 ? { rule: 'file_outside_design', entries } : null;
};

// P5 (carried from the planning triage, 08) — a phase revisits risks the high-level design
// registered. A design that registered none is not evidence a reference is invented.
const riskRule: Rule = (payload, ctx) => {
  if (ctx.riskIds.length === 0) return null;
  const known = new Set(ctx.riskIds);
  for (const phase of payload.phases) {
    const unknown = [...new Set(phase.revisitsRisks)].filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return { rule: 'risk_unknown', phaseId: phase.id, unknown, known: ctx.riskIds };
    }
  }
  return null;
};

// P6 (carried from the planning triage, 08) — every `checkAt: planning` condition of the design's
// and the detailed design's reviewers lands in a phase, by its qualified id, and no phase claims
// one no review raised. On a legacy revise (`phase-rules.ts`) the triage placed the conditions and
// a stored plan carries none, so only the phantom half runs.
const conditionRule: Rule = (payload, ctx) => {
  const known = ctx.planningConditions.map((condition) => condition.id);
  if (!isLegacyRevise(ctx)) {
    const placed = new Set(payload.phases.flatMap((phase) => phase.addressesConditions ?? []));
    const unplaced = known.filter((id) => !placed.has(id));
    if (unplaced.length > 0) return { rule: 'condition_unplaced', unplaced };
  }
  const knownSet = new Set(known);
  for (const phase of payload.phases) {
    const unknown = [...new Set(phase.addressesConditions)].filter((id) => !knownSet.has(id));
    if (unknown.length > 0) return { rule: 'condition_phantom', phaseId: phase.id, unknown, known };
  }
  return null;
};

// R10 — a phase must declare at least one step. Steps carry the developer's
// protocol; a phase with none has no checklist and no way to prove work
// happened in order. Never schema-forced (see `stepSchema` in
// `release-plan.ts`) so this gets the corrective voice instead of a raw zod
// error, same as R7's `files`.
const stepsEmptyRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    if (phase.steps.length === 0) return { rule: 'steps_empty', phaseId: phase.id };
  }
  return null;
};

// R11 — step ids are unique within their own phase (steps from different
// phases may share an id; each is scoped to its phase).
const stepIdDuplicateRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    const seen = new Set<string>();
    const duplicated: string[] = [];
    for (const step of phase.steps) {
      if (seen.has(step.id)) duplicated.push(step.id);
      seen.add(step.id);
    }
    if (duplicated.length > 0) {
      return { rule: 'step_id_duplicate', phaseId: phase.id, duplicated: [...new Set(duplicated)] };
    }
  }
  return null;
};

// R12 — a step's files must be files the phase itself claims. A step cannot
// touch a path its own phase never declared.
const stepFileUnknownRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    const known = new Set(phase.files.map((f) => f.path));
    for (const step of phase.steps) {
      const unknown = [...new Set(step.files)].filter((p) => !known.has(p));
      if (unknown.length > 0) {
        return { rule: 'step_file_unknown', phaseId: phase.id, stepId: step.id, paths: unknown };
      }
    }
  }
  return null;
};

// R13 — every file the phase claims is named by at least one step. A file no
// step touches is work the checklist cannot account for.
const fileUnsteppedRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    const stepped = new Set(phase.steps.flatMap((s) => s.files));
    const missing = phase.files.map((f) => f.path).filter((p) => !stepped.has(p));
    if (missing.length > 0) {
      return { rule: 'file_unstepped', phaseId: phase.id, paths: [...new Set(missing)] };
    }
  }
  return null;
};

// R14 — a step's `after` must name a real step id in the SAME phase, and not
// itself. Cross-phase ordering is the phase's own `after`, not a step's.
const stepAfterUnknownRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    const known = new Set(phase.steps.map((s) => s.id));
    for (const step of phase.steps) {
      const unknown = [...new Set(step.after)].filter((id) => id === step.id || !known.has(id));
      if (unknown.length > 0) {
        return {
          rule: 'step_after_unknown',
          phaseId: phase.id,
          stepId: step.id,
          unknown,
          known: [...known],
        };
      }
    }
  }
  return null;
};

// R15 — a phase's step ordering must not cycle.
const stepAfterCycleRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    const cycle = findStepCycle(phase);
    if (cycle !== null) return { rule: 'step_after_cycle', phaseId: phase.id, cycle };
  }
  return null;
};

// R16 — a step must say what proves it done. Never schema-forced (see
// `stepSchema`) so this gets the corrective voice, same reasoning as R10.
const doneMeansEmptyRule: Rule = (payload) => {
  for (const phase of payload.phases) {
    for (const step of phase.steps) {
      if (step.doneMeans.length === 0) {
        return { rule: 'done_means_empty', phaseId: phase.id, stepId: step.id };
      }
    }
  }
  return null;
};

// R17 — a step's `doneMeans` asks only what the developer's sandbox can do (developer-loop-speed-
// and-judge-convergence 5.3, model-step-tools 8.1): who can make each entry true is
// `classifyDoneMeans` (`done-means.ts`) — the one rule the planner's `classify_done_means` asks.
// Refused with or without `verifiedBy`: that field lists the specs verification runs, it does not
// relax `doneMeans`.
const outsideDeveloperDoneMeansRule: Rule = (payload, ctx) => {
  const required = ctx.requiredVerification ?? [];
  const facts = { required, submitCommands: ctx.submitCommands ?? [] };
  const steps: NonNullable<
    Extract<ReleasePlanFinding, { rule: 'outside_developer_done_means' }>
  >['steps'] = [];
  for (const phase of payload.phases) {
    for (const step of phase.steps) {
      const outside = classifyDoneMeansEntries(step.doneMeans, facts).filter(
        (entry) => entry.performer === 'outside_developer',
      );
      if (outside.length === 0) continue;
      const reasons = outside.flatMap((entry) => entry.reasons);
      steps.push({
        phaseId: phase.id,
        stepId: step.id,
        names: [...new Set(reasons.flatMap((reason) => reason.names))],
        reasons,
      });
    }
  }
  return steps.length > 0 ? { rule: 'outside_developer_done_means', steps, required } : null;
};

// R19 (one-citation-reader 7.2) — every entry of a step's `verifiedBy.specs` is an acceptable spec
// path (`specPathProblem`): repository-relative, one the required script can be handed, and
// matched by the repository's spec patterns. The list goes into the verification run's spec
// manifest as written, so a path the runner would mark `invalid` is refused here, where the
// planner can still fix it, rather than failing the phase's verification after the developer
// delivered.
const verifiedBySpecRule: Rule = (payload, ctx) => {
  const patterns = ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS;
  const entries = payload.phases.flatMap((phase) =>
    phase.steps.flatMap((step) =>
      [...new Set(step.verifiedBy?.specs)].flatMap((path) => {
        const problem = specPathProblem(path, patterns);
        return problem === null ? [] : [{ phaseId: phase.id, stepId: step.id, path, problem }];
      }),
    ),
  );
  return entries.length > 0 ? { rule: 'verified_by_spec_invalid', entries, patterns } : null;
};

const verifiedByWithoutVerificationRule: Rule = (payload, ctx) => {
  if (ctx.specsRunAfterDelivery !== false) return null;
  const entries = payload.phases.flatMap((phase) =>
    phase.steps.flatMap((step) => {
      const specs = [...new Set(step.verifiedBy?.specs)];
      return specs.length === 0 ? [] : [{ phaseId: phase.id, stepId: step.id, specs }];
    }),
  );
  return entries.length > 0 ? { rule: 'verified_by_without_verification', entries } : null;
};

// `design.trace` (design-levels-adoption 6.1), the one registered check every level with a parent
// declares: each phase's files are the detailed design's, and — where no detailed design ran, the
// parent then being the high-level design (9.2) — each phase names the components it builds. A
// path a phase gives a `notInDesignReason` for is a deviation it states (principle 8), not an
// untraced one. Only the kinds the parent has are looked at (the check's own rule), so a plan is
// traced to the one design it built on. A plan with no design to trace to — an untold planner — is
// not traced. ADVISORY: recorded for the plan reviewer; `file_outside_design` and
// `design_component_unplaced` keep their own refusals.
export function releasePlanTraceReferences(payload: SubmitReleasePlanInput): TraceReference[] {
  return payload.phases.flatMap((phase) => [
    ...phase.files
      .filter((file) => (file.notInDesignReason ?? '').trim() === '')
      .map(
        (file): TraceReference => ({
          kind: 'file',
          part: `phase ${phase.id} file ${file.path}`,
          ids: [normalizeRepoPath(file.path) ?? file.path],
          required: true,
        }),
      ),
    { kind: 'component', part: `phase ${phase.id}`, ids: phase.components ?? [], required: true },
  ]);
}

// The parent's ids by kind, as the run's mode has them: the detailed design's files, or the
// high-level design's component keys; null with no design to trace to.
function traceParentIds(ctx: ReleasePlanGateContext): Record<string, string[]> | null {
  const mode = modeOf(ctx);
  if (mode === 'detailed_design')
    return { file: [...ctx.designFiles.map((file) => file.path), ...decisionSpecPaths(ctx)] };
  if (mode === 'solution_design') {
    return { component: (ctx.designComponents ?? []).map((component) => component.key) };
  }
  return null;
}

/**
 * What `design.trace` holds a plan to: the level it traces to — its declared parent, or the one it
 * builds on when the parent's level did not run (`parentWhenSkipped`), read off the declaration —
 * and that level's ids.
 */
export function releasePlanTraceContext(ctx: ReleasePlanGateContext): TraceContext {
  return {
    parentLevel:
      LEVEL_REGISTRY.effectiveParentOf(plannerLevel.id, modeOf(ctx) !== 'solution_design')?.id ??
      'detailed_design',
    parentIds: traceParentIds(ctx),
  };
}

const TRACE_STEP: GateStep<SubmitReleasePlanInput, ReleasePlanGateContext, ReleasePlanFinding> =
  checkStep(
    checkOf('design.trace'),
    (payload) => ({ references: releasePlanTraceReferences(payload) }),
    (_payload, ctx) => releasePlanTraceContext(ctx),
  );

// The gate: the planner's own rules and, in their places, the registered checks its level holds it
// to (`levels/planner.ts`) — every step asked, every finding kept, in this order.
const GATE_STEPS: readonly GateStep<
  SubmitReleasePlanInput,
  ReleasePlanGateContext,
  ReleasePlanFinding
>[] = levelGateSteps(
  plannerLevel,
  [
    ruleStep(uniqueIdsRule),
    ruleStep(orderingRule),
    ruleStep(satisfiesRule),
    ruleStep(phaseNamesFilesRule),
    ...PHASE_RULES.map((rule) => ruleStep(rule)),
    checkStep(
      checkOf('planner.locator-resolve'),
      (payload) => payload,
      (_payload, ctx) => ctx,
    ),
    ruleStep(beyondCodeListedRule),
    ruleStep(beyondCodeUnplacedRule),
    ruleStep(designFileUnplacedRule),
    ruleStep(designComponentUnplacedRule),
    ruleStep(decisionSpecUnplacedRule),
    ruleStep(decisionSpecOffManifestRule),
    ruleStep(fileOutsideDesignRule),
    ruleStep(riskRule),
    ruleStep(conditionRule),
    ruleStep(stepsEmptyRule),
    ruleStep(stepIdDuplicateRule),
    ruleStep(stepFileUnknownRule),
    ruleStep(fileUnsteppedRule),
    ruleStep(stepAfterUnknownRule),
    ruleStep(stepAfterCycleRule),
    ruleStep(doneMeansEmptyRule),
    ruleStep(outsideDeveloperDoneMeansRule),
    ruleStep(verifiedBySpecRule),
    ruleStep(verifiedByWithoutVerificationRule),
    checkStep(
      checkOf('planner.area-placement'),
      (payload) => payload,
      (_payload, ctx) => ctx,
    ),
    TRACE_STEP,
  ],
  CHECKS_THE_ENGINE_RUNS,
);

/** The registered checks this gate runs, in its order (held to `plannerLevel.checks`). */
export const PLANNER_GATE_CHECK_IDS: readonly string[] = gateCheckIds(GATE_STEPS);

/**
 * What a plan's record keeps of its checks (design-levels-adoption 1.2, 6.1;
 * plan-review-on-the-shared-doer-reviewer-base 4.1): every check step's full result, blocking and
 * advisory, clear items included — what its plan reviewer is shown (`recorded-checks.ts`). The
 * engine's two (`obligation-ledger`, `claims`) are recorded beside them by the obligation step.
 */
export function releasePlanRecordedChecks(
  payload: SubmitReleasePlanInput,
  ctx: ReleasePlanGateContext,
): RecordedCheck[] {
  return recordedChecksOf(
    checkResultsOf(GATE_STEPS, payload, ctx),
    (id) => LEVEL_REGISTRY.checksOf(plannerLevel.id).find((check) => check.id === id),
    (finding) => (finding as ReleasePlanFinding).rule,
  );
}

// The first cycle in a directed graph given as node id → the ids it points
// to, as the path that closes it (`P1 → P2 → P1`). Null when it runs one way.
// Used by `findStepCycle` (one phase's step `after`); a phase's own `after` points only up
// (`after_forward`), so it cannot cycle.
function findGraphCycle(nodeIds: string[], edges: Map<string, string[]>): string[] | null {
  const done = new Set<string>();
  const stack: string[] = [];
  const onStack = new Set<string>();

  const walk = (id: string): string[] | null => {
    if (onStack.has(id)) return [...stack.slice(stack.indexOf(id)), id];
    if (done.has(id)) return null;
    stack.push(id);
    onStack.add(id);
    for (const next of edges.get(id) ?? []) {
      const cycle = walk(next);
      if (cycle !== null) return cycle;
    }
    stack.pop();
    onStack.delete(id);
    done.add(id);
    return null;
  };

  for (const id of nodeIds) {
    const cycle = walk(id);
    if (cycle !== null) return cycle;
  }
  return null;
}

// The first cycle in one phase's step `after` graph.
function findStepCycle(phase: ReleasePlanPhase): string[] | null {
  const edges = new Map<string, string[]>(phase.steps.map((s) => [s.id, s.after]));
  return findGraphCycle(
    phase.steps.map((s) => s.id),
    edges,
  );
}

// Ids as they would be typed into the deviation the reason asks for, so the
// model can paste the fix rather than reconstruct it.
function quoted(ids: readonly string[]): string {
  return ids.map((id) => `"${id}"`).join(', ');
}

function listedLine(entry: BeyondCodeEntry): string {
  return `${entry.id} "${collapseWhitespace(entry.text)}"`;
}

// Two voices: nothing was listed (every entry is refused), or the list the
// entry had to come from.
function beyondCodeUnlistedReason(
  finding: Extract<ReleasePlanFinding, { rule: 'beyond_code_unlisted' }>,
): string {
  const sent = quoted(finding.unlisted);
  const from = beyondCodeSourceName(finding.source);
  if (finding.listed.length === 0) {
    return `Phase ${finding.phaseId} carries work beyond code ${from} never named: ${sent}. ${finding.source === 'planning_triage' ? 'The triage' : capitalised(from)} named none, so every phase's beyondCode stays empty. Work that changes a file belongs in the phase files, with a step; checks, checklists and conditions are not work to plan — local verification runs the checks every phase and again at the merge gate. Empty it, then re-submit.`;
  }
  const list = finding.listed.map((entry) => listedLine(entry)).join('; ');
  const which = finding.unlisted.length === 1 ? 'an entry' : 'entries';
  return `Phase ${finding.phaseId}'s beyondCode carries ${which} not on ${from}'s list: ${sent}. Carry entries from that list only — by id in a submit (Rogo stores the listed text), as the exact text in a hand-written result.json: ${list}. A phase cannot add work beyond code ${from} never named; work that changes a file belongs in the phase files, with a step. Then re-submit.`;
}

function itOrThem(paths: readonly string[]): string {
  return paths.length === 1 ? 'it' : 'them';
}

// The corrective deny voice ("…, then re-submit") — rendered at the edge so
// the rules above stay data.
export function renderReleasePlanFinding(finding: ReleasePlanFinding): string {
  switch (finding.rule) {
    case 'phase_id_duplicate': {
      return `Phase ids must be unique — duplicated: ${finding.duplicated.join(', ')}. Give every phase its own id, then re-submit.`;
    }
    case 'after_unknown': {
      return `Phase ${finding.phaseId} waits on phase id(s) that were never declared: ${finding.unknown.join(', ')}. Reference phases from this submission (${finding.known.join(', ')}), then re-submit.`;
    }
    case 'after_self': {
      return `Phase ${finding.phaseId} lists itself in after — a phase cannot follow itself. Remove that entry, then re-submit.`;
    }
    case 'satisfies_unknown': {
      return `Phase ${finding.phaseId} satisfies requirement id(s) that do not exist: ${finding.unknown.join(', ')}. Use ids from the assessment and the design's derived requirements (${finding.known.join(', ') || 'none recorded'}), then re-submit.`;
    }
    case 'phase_without_files': {
      return `Phase ${finding.phaseId} names no files. A phase is code a developer changes and a code review reads — work beyond code alone does not make one, and checks, checklists and conditions are not phases: local verification runs the checks every phase and again at the merge gate. Merge its work into a neighbouring phase, then re-submit.`;
    }
    case 'after_forward':
    case 'split_unreasoned':
    case 'risk_first_unsupported':
    case 'stricter_review_unsupported':
    case 'phase_without_test':
    case 'phase_too_small': {
      return renderPhaseRuleFinding(finding);
    }
    case 'risk_unknown': {
      return `Phase ${finding.phaseId} revisits risk id(s) that are not in the design's risk register: ${finding.unknown.join(', ')}. Use ids from the register (${finding.known.join(', ') || 'it recorded none'}), then re-submit.`;
    }
    case 'condition_unplaced': {
      return `Review condition(s) ${finding.unplaced.join(', ')} are checked at planning and land in no phase. Add each id, exactly as listed, to the addressesConditions of the phase that discharges it, then re-submit.`;
    }
    case 'condition_phantom': {
      return `Phase ${finding.phaseId} addresses condition id(s) no review raised: ${finding.unknown.join(', ')}. The conditions checked at planning are ${finding.known.join(', ') || 'none'} — fix the ids, then re-submit.`;
    }
    case 'path_not_repo_relative': {
      return `Phase ${finding.phaseId} lists ${finding.paths.join(', ')}, which ${finding.paths.length === 1 ? 'is' : 'are'} not repository-relative. Write each path as git names it — 'src/foo/bar.ts', no leading slash, no drive, no '..' — then re-submit.`;
    }
    case 'file_missing': {
      return `Phase ${finding.phaseId} lists ${finding.paths.join(', ')} as existing, but ${finding.paths.length === 1 ? 'that path is' : 'those paths are'} not in the repository. Correct the path, or mark it status: "new" if the phase creates it, then re-submit.`;
    }
    case 'beyond_code_unlisted': {
      return beyondCodeUnlistedReason(finding);
    }
    case 'beyond_code_unplaced': {
      return `${capitalised(beyondCodeSourceName(finding.source))} named work beyond code — ${finding.ids.join(', ')} — that no phase carries. Put each entry, by id, in the phase that owns the work, then re-submit.`;
    }
    case 'design_component_unplaced': {
      return `The high-level design's component(s) ${finding.keys.join(', ')} land in no phase. No detailed design ran, so the plan places the high-level design's components: add each key to the components of the phase that builds it, then re-submit.`;
    }
    case 'design_file_unplaced': {
      return `The detailed design lists ${finding.paths.join(', ')} and no phase places ${itOrThem(finding.paths)}. Every file on the detailed design's list lands in a phase: add each to the files of the phase that changes it, with a step that names it, then re-submit.`;
    }
    case 'decision_spec_unplaced': {
      return `The test decision adds or strengthens tests in ${finding.paths.join(', ')} and no phase places ${itOrThem(finding.paths)}. Every spec file the decision changes lands in a phase, whether or not the detailed design lists it: add each to the files of the phase whose code it shows, with a step that names it, then re-submit.`;
    }
    case 'decision_spec_off_manifest': {
      return `This repository runs specs after the developer delivers, and no step lists ${finding.paths.join(', ')} in its verifiedBy.specs. List each spec file the test decision adds or strengthens in the verifiedBy.specs of the step that writes it, then re-submit.`;
    }
    case 'file_outside_design': {
      const named = finding.entries
        .map((entry) => `phase ${entry.phaseId} names ${entry.paths.join(', ')}`)
        .join('; ');
      return `Not on the detailed design's file list: ${named}. Use the design's paths; a phase that must change a file the design did not list says why in that file's notInDesignReason, which plan review reads. Then re-submit.`;
    }
    case 'steps_empty': {
      return `Phase ${finding.phaseId} declares no steps. Every phase needs at least one step the developer can follow and report — one action, its files, and what proves it done — then re-submit.`;
    }
    case 'step_id_duplicate': {
      return `Phase ${finding.phaseId} has duplicated step id(s): ${finding.duplicated.join(', ')}. Give every step in the phase its own id, then re-submit.`;
    }
    case 'step_file_unknown': {
      return `Phase ${finding.phaseId}, step ${finding.stepId} names file(s) the phase itself does not claim: ${finding.paths.join(', ')}. A step's files must be a subset of the phase's files — fix the step or add the file(s) to the phase, then re-submit.`;
    }
    case 'file_unstepped': {
      return `Phase ${finding.phaseId} claims file(s) no step names: ${finding.paths.join(', ')}. Every phase file must be named by at least one step, then re-submit.`;
    }
    case 'step_after_unknown': {
      return `Phase ${finding.phaseId}, step ${finding.stepId} waits on step id(s) that are not other steps in this phase: ${finding.unknown.join(', ')}. Reference steps declared in this phase (${finding.known.join(', ') || 'none'}), then re-submit.`;
    }
    case 'step_after_cycle': {
      return `Phase ${finding.phaseId}'s step ordering contains a cycle: ${finding.cycle.join(' → ')}. Break it so the steps run one way, then re-submit.`;
    }
    case 'done_means_empty': {
      return `Phase ${finding.phaseId}, step ${finding.stepId} names no way to confirm it is done. Add at least one verifiable statement to doneMeans, then re-submit.`;
    }
    case 'outside_developer_done_means': {
      return outsideDeveloperReason(finding);
    }
    case 'verified_by_spec_invalid': {
      return verifiedBySpecReason(finding);
    }
    case 'verified_by_without_verification': {
      const named = finding.entries
        .map(
          (entry) => `phase ${entry.phaseId}, step ${entry.stepId} names ${codeList(entry.specs)}`,
        )
        .join('; ');
      return `A step's verifiedBy.specs leaves a spec to local verification, but this repository has no required verification script, so nothing runs a spec after the developer delivers: ${named}. Prove each such step with a spec the repository's own checks run in the developer's sandbox, state what that spec asserts in doneMeans, and drop verifiedBy from the step, then re-submit.`;
    }
    case 'new_functional_area_not_planned':
    case 'functional_area_planned_twice':
    case 'functional_area_created_late':
    case 'functional_area_map_files_unlisted': {
      return renderFunctionalAreaPlanFinding(finding);
    }
    case 'trace_unknown':
    case 'trace_missing': {
      // Advisory: never a refusal, so never rendered as one.
      return '';
    }
  }
}

function outsideDeveloperReason(
  finding: Extract<ReleasePlanFinding, { rule: 'outside_developer_done_means' }>,
): string {
  const named = finding.steps
    .map(
      (step) =>
        `phase ${step.phaseId}, step ${step.stepId} names ${step.reasons
          .map((reason) => `${codeList(reason.names)} (${DONE_MEANS_REASON_TEXT[reason.reason]})`)
          .join(', ')}`,
    )
    .join('; ');
  const commands = finding.required.map((fact) => fact.command);
  const required =
    commands.length === 0
      ? ''
      : ` The repository's required verification (${codeList(commands)}) runs in local verification after the developer delivers.`;
  return `A step's doneMeans asks the developer for what its sandbox does not do: ${named}.${required} Rogo runs the repository's checks at the submit and the required verification after it; commits, Rogo's own records and work outside the sandbox are never the developer's — never in doneMeans, with or without verifiedBy. State what the step makes true in the code (what exists, what a test it writes asserts), list spec files only verification can run in that step's verifiedBy.specs, then re-submit.`;
}

const SPEC_PATH_PROBLEM_TEXT: Record<SpecPathProblem, string> = {
  not_repo_relative: 'not repository-relative',
  unsafe_path: `not only ${SPEC_PATH_CHARACTERS}`,
  not_a_spec: "not a spec file by the repository's spec patterns",
};

function verifiedBySpecReason(
  finding: Extract<ReleasePlanFinding, { rule: 'verified_by_spec_invalid' }>,
): string {
  const named = finding.entries
    .map(
      (entry) =>
        `phase ${entry.phaseId}, step ${entry.stepId} names \`${entry.path}\` (${SPEC_PATH_PROBLEM_TEXT[entry.problem]})`,
    )
    .join('; ');
  return `A step's verifiedBy.specs names a path local verification cannot run: ${named}. Each entry is a spec file the step writes, as git names it — 'src/foo/bar.spec.ts', no leading slash, no '..' — holding only ${SPEC_PATH_CHARACTERS} (a shell or a test runner's filter reads anything else, a parenthesis, a bracket or a space among them, as syntax), and matched by the repository's spec patterns (${codeList(finding.patterns)}). Put such a spec at a path without those characters, correct the path, or drop the entry, then re-submit.`;
}

function codeList(names: readonly string[]): string {
  return names.map((name) => `\`${name}\``).join(', ');
}
