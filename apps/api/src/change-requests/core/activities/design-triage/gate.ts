// The `submit_design_triage` gate (design-stage req §1, §§28–32, §36) — the
// rules a schema cannot express, as an ordered list of pure checks.
//
// Same shape as the intake gate (`core/intake/assessment/gate.ts`): each rule
// returns a typed FINDING (data, unit-testable) and one edge function renders
// it into the corrective deny voice the model self-repairs from. Cheap checks
// first; nothing here touches I/O, because everything the rules read was
// assembled into the gate context before the run started.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { compiledRigorOf } from '../../../../governance/core/code-map-driven-governance/hierarchy.js';
import type { DocumentProfile } from '../../../../governance/core/document-driven-governance/profile.js';
import type { AssuranceLevel } from '../../domain/assurance-level.js';
import {
  firstFinding,
  type GateFinding,
  gateFindingsOf,
} from '../../structured-contract/gate-findings.js';
import { unknownRequirementIds } from '../../structured-contract/prior-outputs.js';

import type { SubmitDesignTriageInput } from './schema.js';

export interface DesignTriageGateContext {
  // Compiled functional-area index of the worktree — carries the per-area
  // `rigor` floor (req §29).
  areaIndex: CompiledAreaIndex;
  // The intake's area classification, from the request_intake output.
  assessmentAreas: { area: string; role: 'primary' | 'touched' }[];
  // R-ids from the intake's requirements; empty when no set was recorded,
  // which the shared membership rule reads as "cannot check".
  requirementIds: string[];
  // Ids of ACCEPTED decisions in `_rogo/decisions/`; empty when the store is.
  acceptedDecisionIds: string[];
  // Analysis contract ids solution-design can actually discharge. The zod
  // enum guards the wire; this guards enum-vs-registry drift.
  knownAnalysisKinds: string[];
  // The CR-wide document superset (doc-catalog Phase 3), resolved FRESH here
  // — design triage is the writer: its renderer commits this as
  // `documents-profile.json`, the file every downstream activity pins to.
  documentProfile: DocumentProfile;
  // The operator's level pin for this CR, resolved change_request →
  // repository → none. Null = nothing pinned, so `deriveAssuranceLevel`
  // decides. Read once here so `toOutput` can hoist the answer without a
  // second lookup — and so the workflow never does one at all.
  assuranceLevelPin: AssuranceLevel | null;
}

export type RigorClass = 'minimal' | 'full';

export type DesignTriageFinding =
  | { rule: 'analysis_unknown'; unknown: string[]; known: string[] }
  | { rule: 'analysis_below_full'; depth: string; kinds: string[] }
  | { rule: 'rigor_floor'; depth: string; floor: RigorClass; areas: string[] }
  | { rule: 'migration_below_full'; depth: string; locations: string[] }
  | { rule: 'rigor_reading_missing'; missing: string[] }
  | { rule: 'rigor_reading_extra'; extra: string[] }
  | {
      rule: 'rigor_reading_wrong';
      area: string;
      claimed: RigorClass | null;
      actual: RigorClass | null;
    }
  | { rule: 'rigor_judged_flag'; claimed: boolean; actual: boolean }
  | { rule: 'one_way_below_full'; depth: string; titles: string[] }
  | { rule: 'assumption_missing'; questionIds: string[] }
  | { rule: 'split_requirements_unknown'; unknown: string[]; known: string[] }
  | { rule: 'decline_citation_unknown'; cited: string; known: string[] }
  | { rule: 'supersedes_unknown'; unknown: string[]; known: string[] };

// A rank function rather than a lookup object: an indexed lookup on a
// payload-derived key is an object-injection sink the linter (rightly) flags.
// Depth and rigor share one scale — a depth IS the rigor a design gets.
export function rigorRank(rigor: RigorClass): number {
  return rigor === 'full' ? 2 : 1;
}

export function designTriageGateReason(
  payload: SubmitDesignTriageInput,
  ctx: DesignTriageGateContext,
): string | null {
  for (const rule of GATE_RULES) {
    const finding = rule(payload, ctx);
    if (finding !== null) return renderDesignTriageFinding(finding);
  }
  return null;
}

// The same first-fail judgement, typed: the failing rule's name as its code
// (design-review-convergence 1.1). Every finding in one denial comes with this
// gate's rewrite (7.6).
export function designTriageGateFindings(
  payload: SubmitDesignTriageInput,
  ctx: DesignTriageGateContext,
): GateFinding[] {
  return gateFindingsOf(firstFinding(GATE_RULES, payload, ctx), renderDesignTriageFinding);
}

type Rule = (
  payload: SubmitDesignTriageInput,
  ctx: DesignTriageGateContext,
) => DesignTriageFinding | null;

// G2 — the demanded analysis must be one solution-design can discharge, and
// only a full design runs analyses at all (req §9, §28).
const analysisRule: Rule = (payload, ctx) => {
  const known = new Set(ctx.knownAnalysisKinds);
  const unknown = [...new Set(payload.requiredAnalyses.map((a) => a.kind))].filter(
    (kind) => !known.has(kind),
  );
  if (unknown.length > 0) {
    return { rule: 'analysis_unknown', unknown, known: ctx.knownAnalysisKinds };
  }
  if (payload.requiredAnalyses.length > 0 && payload.verdict.depth !== 'full') {
    return {
      rule: 'analysis_below_full',
      depth: payload.verdict.depth,
      kinds: [...new Set(payload.requiredAnalyses.map((a) => a.kind))],
    };
  }
  return null;
};

// G3 — the rigor floor (req §29). Recomputed from the compiled index, never
// taken from the payload: this IS the deterministic escalation for crossing a
// higher-class area.
const rigorFloorRule: Rule = (payload, ctx) => {
  const floor = computeRigorFloor(ctx);
  if (floor === null) return null;
  if (rigorRank(payload.verdict.depth) >= rigorRank(floor.rigor)) return null;
  return {
    rule: 'rigor_floor',
    depth: payload.verdict.depth,
    floor: floor.rigor,
    areas: floor.areas,
  };
};

// G3b — a migration floors the depth at `full`.
//
// Rigor used to hang entirely on a DECLARED area class (G3): a repo that never
// wrote `rigor:` into its code map had no floor at all, and depth fell back to
// whatever the analyst judged. On the rig every area reads `rigor: null`, so a
// change that adds a stored field to every existing invoice — a one-way door
// against live data — was designed at `minimal` and the reviewers then spent
// both their cycles asking for the alternatives a full design would have
// written.
//
// The signal was already there and already trusted: `deriveAssuranceLevel`
// escalates to L3 on exactly this risk kind. Weighting it for the REVIEW but
// not for the DESIGN is the asymmetry — a change too risky to review at L2 is
// not a change to design at minimal depth. So the same reading floors both.
//
// Payload-derived, like G2's `requiredAnalyses` floor: the analyst names the
// risk kind, and naming `migration` is what makes this fire.
const migrationDepthRule: Rule = (payload) => {
  if (payload.verdict.depth === 'full') return null;
  const migrations = payload.risks.filter((risk) => risk.kind === 'migration');
  if (migrations.length === 0) return null;
  return {
    rule: 'migration_below_full',
    depth: payload.verdict.depth,
    locations: migrations.map((risk) => risk.location),
  };
};

// G3c — a one-way door floors the depth at `full`.
//
// The same argument as G3b, on the signal beside it. Reversibility already
// travels on every proposed decision (`reversibility: one_way | two_way`) and
// the workflow already escalates the REVIEW to L3 when the solution design
// hoists one — but the triage collects the same field one step earlier and
// nothing read it, so a triage that recorded a one-way door could still route
// the design at `minimal`. Weighting a fact for the review and not for the
// design is the asymmetry G3b removed for migrations; this removes it for the
// other irreversible kind.
//
// Payload-derived, like G3b: the analyst says the door is one-way, and saying
// so is what makes this fire.
const oneWayDepthRule: Rule = (payload) => {
  if (payload.verdict.depth === 'full') return null;
  const oneWay = payload.decisions.filter((decision) => decision.reversibility === 'one_way');
  if (oneWay.length === 0) return null;
  return {
    rule: 'one_way_below_full',
    depth: payload.verdict.depth,
    titles: oneWay.map((decision) => decision.title),
  };
};

// G4 — citation honesty (req §29): one reading per classified area, each
// value equal to the compiled index's, and the judged-without-class flag
// matching reality. A misquote rejects, which is what makes "cites the class
// it read" true by construction rather than by trust.
//
// A backstop now (pipeline-efficiency #9a). On a submit, the contract's
// `normalise` fills `rigor` from the same two helpers below
// (`server-filled.ts`), so this guards the FILLED value and fires only if the
// filler were wrong. It still judges a hand-written `result.json` in full,
// which never passes through `normalise`.
const rigorReadingRule: Rule = (payload, ctx) => {
  const classified = classifiedAreas(ctx);
  const declared = new Map(payload.rigor.readings.map((r) => [r.area, r.rigor]));

  const missing = classified.filter((area) => !declared.has(area));
  if (missing.length > 0) return { rule: 'rigor_reading_missing', missing };

  const extra = [...declared.keys()].filter((area) => !classified.includes(area));
  if (extra.length > 0) return { rule: 'rigor_reading_extra', extra };

  const compiled = compiledRigor(ctx);
  for (const area of classified) {
    const claimed = declared.get(area) ?? null;
    const actual = compiled.get(area) ?? null;
    if (claimed !== actual) return { rule: 'rigor_reading_wrong', area, claimed, actual };
  }

  const anyDeclared = classified.some((area) => (compiled.get(area) ?? null) !== null);
  if (payload.rigor.judgedWithoutDeclaredClass === anyDeclared) {
    return {
      rule: 'rigor_judged_flag',
      claimed: payload.rigor.judgedWithoutDeclaredClass,
      actual: !anyDeclared,
    };
  }
  return null;
};

// G5 — the proceed-by-default path needs the assumption it proceeds on
// (req §36).
const assumptionRule: Rule = (payload) => {
  const missing = payload.questions.forRequester
    .filter((q) => !q.blocking && (q.assumptionIfUnanswered ?? '').trim() === '')
    .map((q) => q.id);
  return missing.length > 0 ? { rule: 'assumption_missing', questionIds: missing } : null;
};

// G6 — scope verbs must be grounded (req §32): a split slices real
// requirements, and a decline cites a decision somebody actually made.
// Requirement membership — and the skip when no set was recorded — is the
// shared rule's (`unknownRequirementIds`).
const scopeRule: Rule = (payload, ctx) => {
  // Null and absent both mean "nothing proposed" on the wire (see the schema).
  const proposal = payload.scopeProposal ?? undefined;
  if (proposal === undefined) return null;
  if (proposal.verb === 'split') {
    const unknown = unknownRequirementIds(
      proposal.slices.flatMap((slice) => slice.requirementIds),
      ctx.requirementIds,
    );
    return unknown === null
      ? null
      : { rule: 'split_requirements_unknown', unknown, known: ctx.requirementIds };
  }
  if (proposal.verb === 'decline') {
    return ctx.acceptedDecisionIds.includes(proposal.contradictsDecision)
      ? null
      : {
          rule: 'decline_citation_unknown',
          cited: proposal.contradictsDecision,
          known: ctx.acceptedDecisionIds,
        };
  }
  return null;
};

// G7 — a decision may only supersede one that exists (req §24, §30).
const supersedesRule: Rule = (payload, ctx) => {
  const known = new Set(ctx.acceptedDecisionIds);
  const unknown = payload.decisions
    .map((d) => d.supersedes)
    .filter((id): id is string => id !== undefined)
    .filter((id) => !known.has(id));
  return unknown.length > 0
    ? { rule: 'supersedes_unknown', unknown, known: ctx.acceptedDecisionIds }
    : null;
};

const GATE_RULES: Rule[] = [
  analysisRule,
  rigorFloorRule,
  migrationDepthRule,
  oneWayDepthRule,
  rigorReadingRule,
  assumptionRule,
  scopeRule,
  supersedesRule,
];

// The strongest floor any classified area declares, and which areas declared
// it. Exported because `toOutput` records the same value as the audit trail.
// Each area's floor is `compiledRigor`'s: the strictest over everything it
// covers.
export function computeRigorFloor(
  ctx: DesignTriageGateContext,
): { rigor: RigorClass; areas: string[] } | null {
  const compiled = compiledRigor(ctx);
  let best: RigorClass | null = null;
  const areas: string[] = [];
  for (const { area } of ctx.assessmentAreas) {
    const rigor = compiled.get(area) ?? null;
    if (rigor === null) continue;
    if (best === null || rigorRank(rigor) > rigorRank(best)) {
      best = rigor;
      areas.length = 0;
    }
    if (rigor === best) areas.push(area);
  }
  return best === null ? null : { rigor: best, areas };
}

// Each classified area's rigor class, as the compiled index states it: the
// STRICTEST over every folder the functional area covers — its own, its
// descendants', or its nearest ancestor's when it has none (`coveredLabels`)
// — so a parent answers to the floor any child declares
// (functional-area-hierarchy 2.2). A former id answers for every functional
// area it became (2.4); an id the map does not know declares nothing.
// Exported for the filler (`server-filled.ts`): G4 and the value it guards
// read one map.
export function compiledRigor(
  ctx: Pick<DesignTriageGateContext, 'areaIndex' | 'assessmentAreas'>,
): Map<string, RigorClass | null> {
  const ids = new Set(ctx.assessmentAreas.map((a) => a.area));
  return new Map([...ids].map((id) => [id, compiledRigorOf(ctx.areaIndex, id)]));
}

// The areas that owe a rigor reading: every area the assessment classified,
// once each, minus the `unmapped` pseudo-area (it declares nothing to read).
export function classifiedAreas(ctx: Pick<DesignTriageGateContext, 'assessmentAreas'>): string[] {
  return [...new Set(ctx.assessmentAreas.map((a) => a.area).filter((area) => area !== 'unmapped'))];
}

// The corrective deny voice ("…, then re-submit") — rendered at the edge so
// the rules above stay data.
export function renderDesignTriageFinding(finding: DesignTriageFinding): string {
  switch (finding.rule) {
    case 'analysis_unknown': {
      return `Unknown requiredAnalyses kind(s): ${finding.unknown.join(', ')}. The design can only discharge ${finding.known.join(', ')} — use one of those or drop the demand, then re-submit.`;
    }
    case 'analysis_below_full': {
      return `requiredAnalyses (${finding.kinds.join(', ')}) demands work only a FULL design performs, but the verdict is '${finding.depth}'. Raise the depth to 'full' or drop the analyses, then re-submit.`;
    }
    case 'rigor_floor': {
      return `Area(s) ${finding.areas.join(', ')} declare rigor '${finding.floor}'; depth '${finding.depth}' is below that floor. Raise the depth to at least '${finding.floor}', then re-submit.`;
    }
    case 'migration_below_full': {
      return `A migration risk (${finding.locations.join(', ')}) is a change against data that already exists — a one-way door, and the same reading that puts this review at L3. Depth '${finding.depth}' is below that: raise it to 'full' so the design writes its alternatives and traceability, or reclassify the risk if it is genuinely not a migration, then re-submit.`;
    }
    case 'one_way_below_full': {
      return `Decision(s) ${finding.titles.join(', ')} are recorded as one-way doors — undoing them takes more than reverting the commit, which is exactly what a full design is for. Depth '${finding.depth}' is below that: raise it to 'full' so the design writes the alternatives that were weighed before the door closed, or record the decision as two_way if it genuinely reverts cleanly, then re-submit.`;
    }
    case 'rigor_reading_missing': {
      return `rigor.readings must carry one reading per classified area — missing: ${finding.missing.join(', ')}. Read each area's declared class from the code map and record it, then re-submit.`;
    }
    case 'rigor_reading_extra': {
      return `rigor.readings names area(s) the assessment did not classify: ${finding.extra.join(', ')}. Record readings only for the areas this change touches, then re-submit.`;
    }
    case 'rigor_reading_wrong': {
      return `rigor.readings misquotes area '${finding.area}': you recorded ${describeRigor(finding.claimed)}, the code map declares ${describeRigor(finding.actual)}. Quote what the map says, then re-submit.`;
    }
    case 'rigor_judged_flag': {
      return `judgedWithoutDeclaredClass is ${String(finding.claimed)}, but it should be ${String(finding.actual)} — ${finding.actual ? 'no touched area declares a rigor class, so say so' : 'at least one touched area declares one, so the depth is not judged unaided'}. Fix the flag, then re-submit.`;
    }
    case 'assumption_missing': {
      return `Non-blocking requester question(s) ${finding.questionIds.join(', ')} carry no assumptionIfUnanswered. A question design proceeds past needs the assumption it proceeds on — add it, or mark the question blocking, then re-submit.`;
    }
    case 'split_requirements_unknown': {
      return `Split slices name requirement id(s) that do not exist: ${finding.unknown.join(', ')}. Use ids from the assessment (${finding.known.join(', ') || 'none recorded'}), then re-submit.`;
    }
    case 'decline_citation_unknown': {
      return `decline cites decision '${finding.cited}', which is not an accepted decision in the decision memory (${finding.known.join(', ') || 'the store is empty'}). A decline must name the decision it contradicts, then re-submit.`;
    }
    case 'supersedes_unknown': {
      return `decisions supersede id(s) that do not exist: ${finding.unknown.join(', ')}. Supersede only accepted decisions (${finding.known.join(', ') || 'the store is empty'}), then re-submit.`;
    }
  }
}

function describeRigor(rigor: RigorClass | null): string {
  return rigor === null ? 'no declared class' : `'${rigor}'`;
}
