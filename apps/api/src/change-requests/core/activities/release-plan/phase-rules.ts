// The phase rules (_plans/mvp-rework/06-phase-rules.md), on the planner's gate: why a plan splits
// and what every phase holds at minimum. One phase is the default and a complete plan; a split
// names its reason on every phase (`splitReason`: `risk_first`, `stricter_review` or `one_run` —
// a closed list); a phase that names code names the tests for it; `after` points up. PURE — every
// fact is on the gate context.
//
// Legacy revise (_plans/mvp-rework/08-planner.md). A revise of a plan accepted before these rules
// — its base has no `splitReason` on any phase — is judged by them only on the phases it changed
// against the base (by phase id, the phase's own part as `whatChanged` names it, its steps
// aside), so a fix to one step of an
// in-flight CR's plan is not refused for an old 2-file `standaloneReason` phase or an old forward
// `after` that plan review never named. A changed phase meets the rules in full.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { countOf } from '@rogo/api-schemas/primitives';

import { touchedAreasOf } from '../../../../governance/core/code-map-driven-governance/touched-areas.js';
import { DEFAULT_SPEC_PATTERNS } from '../../../../shared/core/domain/spec-patterns.js';
import { isTestFile } from '../../../../shared/core/domain/test-files.js';
import { changedKeys } from '../../review-protocol/adapter.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';
import { phasesWithoutSteps } from './parts.js';
import { isPhaseCodeFile } from './phase-files.js';
import type { ReleasePlanPhase, SubmitReleasePlanInput } from './schema.js';
import { MIN_FILES_PER_PHASE } from './schema.js';

export type PhaseRuleFinding =
  | { rule: 'after_forward'; phaseId: string; later: string[] }
  | { rule: 'split_unreasoned'; phaseIds: string[]; phases: number }
  | { rule: 'risk_first_unsupported'; phaseIds: string[]; missing: 'riskiestPart' | 'dependant' }
  | { rule: 'stricter_review_unsupported'; phaseIds: string[]; missing: 'full_area' | 'rest' }
  | { rule: 'phase_without_test'; phaseIds: string[]; code: Record<string, string[]> }
  | { rule: 'phase_too_small'; phaseId: string; paths: string[]; phases: number };

// What the phase rules read of the gate context.
export interface PhaseRuleContext {
  // The compiled code map. Absent or `format: 'none'` — the repo has no map — skips
  // `stricter_review_unsupported`, as every area rule is skipped without one.
  areaIndex?: CompiledAreaIndex;
  revise?: ReviseBase;
  // The repository's spec patterns (`readSpecPatterns`): which of a phase's files are tests to
  // `phase_without_test`, as to the developer's `deferredSpecs`. Absent: the defaults.
  specPatterns?: readonly string[];
}

type PhaseRule = (
  payload: SubmitReleasePlanInput,
  ctx: PhaseRuleContext,
) => PhaseRuleFinding | null;

// The split kinds that let a phase stand under `MIN_FILES_PER_PHASE` files (06 D4).
const SMALL_PHASE_KINDS: ReadonlySet<string> = new Set(['risk_first', 'stricter_review']);

// ── which phases the rules judge ────────────────────────────────────────────

/**
 * The ids of the phases these rules judge: every phase, or on a legacy revise only the phases
 * changed against the base (a phase the base does not have is changed).
 */
export function judgedPhaseIds(
  payload: SubmitReleasePlanInput,
  ctx: Pick<PhaseRuleContext, 'revise'>,
): ReadonlySet<string> {
  const all = new Set(payload.phases.map((phase) => phase.id));
  const base = legacyBase(ctx.revise);
  if (base === null) return all;
  // The phase's own part (`parts.ts`: the phase without its steps) — what these rules read. A
  // revise that edits only a phase's steps leaves the phase as it was accepted.
  const changed = new Set(
    changedKeys(phasesWithoutSteps(base), phasesWithoutSteps(payload), (phase) => phase.id),
  );
  return new Set([...all].filter((id) => changed.has(id)));
}

/** Whether this run revises a plan accepted before the phase rules. */
export function isLegacyRevise(ctx: Pick<PhaseRuleContext, 'revise'>): boolean {
  return legacyBase(ctx.revise) !== null;
}

// The base plan when it predates the phase rules — no phase names a `splitReason`; null when the
// run is not a revise, or its base already met them.
function legacyBase(revise: ReviseBase | undefined): SubmitReleasePlanInput | null {
  const base = revise?.basePayload as SubmitReleasePlanInput | undefined;
  if (base === undefined || !Array.isArray(base.phases)) return null;
  return base.phases.some((phase) => phase.splitReason !== undefined) ? null : base;
}

function blank(text: string | undefined): boolean {
  return (text ?? '').trim() === '';
}

function hasReason(phase: ReleasePlanPhase): boolean {
  return phase.splitReason !== undefined && !blank(phase.splitReason.why);
}

// ── the rules ───────────────────────────────────────────────────────────────

// `after` names only phases above: phases run in list order (`PhaseSynthesizer`), so a phase that
// waits on one below waits on something not built yet. With it, `after` can no longer cycle.
// Runs after `after_self` and `after_unknown` (the gate's ordering rule asks them first).
export function afterForwardFinding(
  payload: SubmitReleasePlanInput,
  ctx: PhaseRuleContext,
): PhaseRuleFinding | null {
  const judged = judgedPhaseIds(payload, ctx);
  const order = new Map(payload.phases.map((phase, index) => [phase.id, index]));
  for (const [index, phase] of payload.phases.entries()) {
    if (!judged.has(phase.id)) continue;
    const later = [
      ...new Set(
        phase.after.map((entry) => entry.phaseId).filter((id) => (order.get(id) ?? -1) > index),
      ),
    ];
    if (later.length > 0) return { rule: 'after_forward', phaseId: phase.id, later };
  }
  return null;
}

// A plan of more than one phase names, on every phase, the reason for the boundary it sits on.
const splitUnreasonedRule: PhaseRule = (payload, ctx) => {
  if (payload.phases.length < 2) return null;
  const judged = judgedPhaseIds(payload, ctx);
  const phaseIds = payload.phases
    .filter((phase) => judged.has(phase.id) && !hasReason(phase))
    .map((phase) => phase.id);
  return phaseIds.length > 0
    ? { rule: 'split_unreasoned', phaseIds, phases: payload.phases.length }
    : null;
};

// `risk_first` holds for the plan when some `risk_first` phase names the `riskiestPart` it proves
// and a later `risk_first` phase builds on it (`after`).
const riskFirstRule: PhaseRule = (payload, ctx) => {
  // One phase is no split: a reason on it judges nothing (06, "Single phase").
  if (payload.phases.length < 2) return null;
  const riskFirst = payload.phases.filter((phase) => phase.splitReason?.kind === 'risk_first');
  if (riskFirst.length === 0 || !touchesAny(riskFirst, payload, ctx)) return null;
  const provers = riskFirst.filter((phase) => !blank(phase.riskiestPart));
  if (provers.length === 0) {
    return {
      rule: 'risk_first_unsupported',
      phaseIds: riskFirst.map((phase) => phase.id),
      missing: 'riskiestPart',
    };
  }
  const order = new Map(payload.phases.map((phase, index) => [phase.id, index]));
  const supported = provers.some((prover) =>
    riskFirst.some(
      (later) =>
        (order.get(later.id) ?? -1) > (order.get(prover.id) ?? -1) &&
        later.after.some((entry) => entry.phaseId === prover.id),
    ),
  );
  return supported
    ? null
    : {
        rule: 'risk_first_unsupported',
        phaseIds: provers.map((phase) => phase.id),
        missing: 'dependant',
      };
};

// `stricter_review` holds when one phase names a file under a `rigor: full` folder (its code
// review is raised to L3) and another names none. Planned paths, `new` ones too.
const stricterReviewRule: PhaseRule = (payload, ctx) => {
  const index = ctx.areaIndex;
  if (payload.phases.length < 2 || index === undefined || index.format === 'none') return null;
  const stricter = payload.phases.filter((phase) => phase.splitReason?.kind === 'stricter_review');
  if (stricter.length === 0 || !touchesAny(stricter, payload, ctx)) return null;
  const full = payload.phases.filter(
    (phase) =>
      touchedAreasOf(
        index,
        phase.files.map((file) => file.path),
      ).level === 3,
  );
  const phaseIds = stricter.map((phase) => phase.id);
  if (full.length === 0)
    return { rule: 'stricter_review_unsupported', phaseIds, missing: 'full_area' };
  if (full.length === payload.phases.length) {
    return { rule: 'stricter_review_unsupported', phaseIds, missing: 'rest' };
  }
  return null;
};

// A phase that names code names a test for it, or says why not (06 D3).
const phaseWithoutTestRule: PhaseRule = (payload, ctx) => {
  const judged = judgedPhaseIds(payload, ctx);
  const patterns = ctx.specPatterns ?? DEFAULT_SPEC_PATTERNS;
  const untested = payload.phases.flatMap((phase): [string, string[]][] => {
    if (!judged.has(phase.id) || !blank(phase.noTestReason)) return [];
    const paths = [...new Set(phase.files.map((file) => file.path))];
    const named = paths.filter((path) => isPhaseCodeFile(path, patterns));
    if (named.length === 0 || paths.some((path) => isTestFile(path, patterns))) return [];
    return [[phase.id, named]];
  });
  return untested.length > 0
    ? {
        rule: 'phase_without_test',
        phaseIds: untested.map(([id]) => id),
        code: Object.fromEntries(untested),
      }
    : null;
};

// R17 — in a plan of more than one phase, a phase under `MIN_FILES_PER_PHASE` distinct paths
// merges into a neighbour unless its split is `risk_first` or `stricter_review` (06 D4). A
// single-phase plan has no neighbour. Distinct paths: a file listed twice does not make a phase
// fuller.
const smallPhaseRule: PhaseRule = (payload, ctx) => {
  if (payload.phases.length < 2) return null;
  const judged = judgedPhaseIds(payload, ctx);
  for (const phase of payload.phases) {
    if (!judged.has(phase.id)) continue;
    const paths = [...new Set(phase.files.map((file) => file.path))];
    if (paths.length >= MIN_FILES_PER_PHASE) continue;
    if (SMALL_PHASE_KINDS.has(phase.splitReason?.kind ?? '')) continue;
    return { rule: 'phase_too_small', phaseId: phase.id, paths, phases: payload.phases.length };
  }
  return null;
};

// Whether any of `phases` is one the rules judge on this run.
function touchesAny(
  phases: readonly ReleasePlanPhase[],
  payload: SubmitReleasePlanInput,
  ctx: PhaseRuleContext,
): boolean {
  const judged = judgedPhaseIds(payload, ctx);
  return phases.some((phase) => judged.has(phase.id));
}

/** The phase rules after the ordering rule, in the order the denial lists them. */
export const PHASE_RULES: readonly PhaseRule[] = [
  splitUnreasonedRule,
  smallPhaseRule,
  riskFirstRule,
  stricterReviewRule,
  phaseWithoutTestRule,
];

// ── the corrective voice ────────────────────────────────────────────────────

function list(ids: readonly string[]): string {
  return ids.join(', ');
}

export function renderPhaseRuleFinding(finding: PhaseRuleFinding): string {
  switch (finding.rule) {
    case 'after_forward': {
      return `Phase ${finding.phaseId} waits on ${list(finding.later)}, which ${finding.later.length === 1 ? 'runs' : 'run'} after it — phases run in the order listed. Move ${list(finding.later)} above ${finding.phaseId}, or drop the entry, then re-submit.`;
    }
    case 'split_unreasoned': {
      const which =
        finding.phaseIds.length === 1
          ? `${list(finding.phaseIds)} does`
          : `${list(finding.phaseIds)} do`;
      return `A plan of ${String(finding.phases)} phases names why each is a phase of its own, and ${which} not. Add splitReason (risk_first, stricter_review or one_run, with why) — or merge them into a neighbour; one phase is a complete plan. Then re-submit.`;
    }
    case 'risk_first_unsupported': {
      const missing =
        finding.missing === 'riskiestPart'
          ? 'no phase names the riskiestPart it proves'
          : `no later phase builds on ${list(finding.phaseIds)}`;
      return `This plan splits risk_first but ${missing}. Name the part in the riskiestPart of the phase that proves it, and that phase in the after of the later risk_first phases — or give the split another reason — then re-submit.`;
    }
    case 'stricter_review_unsupported': {
      const missing =
        finding.missing === 'full_area'
          ? 'no phase holds a file under a rigor: full folder'
          : 'no phase is left without one';
      return `This plan splits stricter_review (${list(finding.phaseIds)}) but ${missing}. Only the files under a rigor: full folder raise one phase's code review; split for another reason or merge, then re-submit.`;
    }
    case 'phase_without_test': {
      const phases = Object.entries(finding.code)
        .map(([id, paths]) => `Phase ${id} changes code (${list(paths)})`)
        .join('; ');
      return `${phases} and names no test. The tests for a phase's code are in the phase: add the spec it writes or changes to its files and steps — or, if no test changes, say why in noTestReason. Then re-submit.`;
    }
    case 'phase_too_small': {
      return `Phase ${finding.phaseId} names ${countOf(finding.paths.length, 'file')} (${list(finding.paths)}) in a plan of ${String(finding.phases)} phases. A phase under ${String(MIN_FILES_PER_PHASE)} files merges into a neighbouring phase, unless it is risk_first or stricter_review — say which in its splitReason, then re-submit.`;
    }
  }
}
