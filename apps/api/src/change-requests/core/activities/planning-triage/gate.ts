// The `submit_planning_triage` gate (design-stage req §12, §18, §35) — the
// rules a schema cannot express, as an ordered list of pure checks.
//
// Same shape as its siblings (`core/intake/assessment/gate.ts`,
// `activities/design-triage/gate.ts`): each rule returns a typed FINDING
// (data, unit-testable) and one edge function renders it into the corrective
// deny voice the model self-repairs from. Nothing here touches I/O — every
// fact the rules read was assembled into the gate context before the run.
//
// What is deliberately NOT gated: total requirement coverage. An
// intentionally partial slicing may submit; demanding the full set is plan
// review's job (req §13). The renderer shows the uncovered ids so the
// reviewer sees exactly what was left out.

import {
  firstFinding,
  type GateFinding,
  gateFindingsOf,
} from '../../structured-contract/gate-findings.js';
import { unknownRequirementIds } from '../../structured-contract/prior-outputs.js';

import type { SubmitPlanningTriageInput } from './schema.js';

export interface PlanningTriageGateContext {
  // R-ids from the intake plus the design's derived D-ids (req §33); R-ids
  // alone when design was skipped. Empty when no set was recorded, which the
  // shared membership rule reads as "cannot check".
  requirementIds: string[];
  // TOLD, never inferred (req §12): the seeded planning step carries it and
  // the executor threads it through `stepParameters`. "design.md wasn't on
  // disk" is not evidence.
  designWasSkipped: boolean;
  // Ids from the design's risk register; empty when design was skipped.
  riskIds: string[];
  // The design review's `checkAt: 'planning'` conditions; empty when no
  // review ran or the verdict carried none.
  planningConditions: { id: string; condition: string }[];
}

export type PlanningTriageFinding =
  | { rule: 'satisfies_unknown'; phaseId: string; unknown: string[]; known: string[] }
  | { rule: 'thinnest_not_first'; named: string; first: string }
  | { rule: 'thinnest_depends'; phaseId: string; after: string[] }
  | { rule: 'phase_id_duplicate'; duplicated: string[] }
  | { rule: 'after_unknown'; phaseId: string; unknown: string[]; known: string[] }
  | { rule: 'after_self'; phaseId: string }
  | { rule: 'after_cycle'; cycle: string[] }
  | { rule: 'design_told'; claimed: boolean; actual: boolean }
  | { rule: 'risk_without_design'; phaseId: string; ids: string[] }
  | { rule: 'risk_unknown'; phaseId: string; unknown: string[]; known: string[] }
  | { rule: 'condition_unplaced'; unplaced: string[] }
  | { rule: 'condition_phantom'; phaseId: string; unknown: string[]; known: string[] };

export function planningTriageGateReason(
  payload: SubmitPlanningTriageInput,
  ctx: PlanningTriageGateContext,
): string | null {
  for (const rule of GATE_RULES) {
    const finding = rule(payload, ctx);
    if (finding !== null) return renderPlanningTriageFinding(finding);
  }
  return null;
}

// The same first-fail judgement, typed: the failing rule's name as its code
// (design-review-convergence 1.1). Every finding in one denial comes with this
// gate's rewrite (7.6).
export function planningTriageGateFindings(
  payload: SubmitPlanningTriageInput,
  ctx: PlanningTriageGateContext,
): GateFinding[] {
  return gateFindingsOf(firstFinding(GATE_RULES, payload, ctx), renderPlanningTriageFinding);
}

type Rule = (
  payload: SubmitPlanningTriageInput,
  ctx: PlanningTriageGateContext,
) => PlanningTriageFinding | null;

// P1 — every requirement a phase claims must exist. The per-phase `min(1)` is
// zod's job; this is the one that checks the ids are real, so a phase cannot
// justify itself with a requirement nobody wrote. Membership — and the skip
// when no set was recorded — is the shared rule's (`unknownRequirementIds`).
const satisfiesRule: Rule = (payload, ctx) => {
  for (const phase of payload.phases) {
    const unknown = unknownRequirementIds(phase.satisfies, ctx.requirementIds);
    if (unknown !== null) {
      return { rule: 'satisfies_unknown', phaseId: phase.id, unknown, known: ctx.requirementIds };
    }
  }
  return null;
};

// P2 — the thinnest end-to-end slice is the FIRST phase and depends on
// nothing: integration risk surfaces early or it surfaces last, and last is
// where projects die.
//
// Its first half is a backstop now (pipeline-efficiency #9b): on a submit the
// contract's `normalise` names the first phase itself (`server-filled.ts`), so
// `thinnest_not_first` guards the FILLED id and fires only if the filler were
// wrong — or on a hand-written `result.json`, which never passes through
// `normalise`. `thinnest_depends` is still the model's to satisfy.
const thinnestSliceRule: Rule = (payload) => {
  const first = payload.phases[0];
  if (first === undefined) return null; // zod's min(1) already rejected this
  if (payload.thinnestSlice.phaseId !== first.id) {
    return { rule: 'thinnest_not_first', named: payload.thinnestSlice.phaseId, first: first.id };
  }
  if (first.after.length > 0) {
    return {
      rule: 'thinnest_depends',
      phaseId: first.id,
      after: first.after.map((a) => a.phaseId),
    };
  }
  return null;
};

// P3 — the ordering must be an ordering: unique ids, real targets, no phase
// following itself, no cycle. Phase counts are single digits, so a plain DFS
// is the whole algorithm.
const orderingRule: Rule = (payload) => {
  const seen = new Set<string>();
  const duplicated: string[] = [];
  for (const phase of payload.phases) {
    if (seen.has(phase.id)) duplicated.push(phase.id);
    seen.add(phase.id);
  }
  if (duplicated.length > 0) {
    return { rule: 'phase_id_duplicate', duplicated: [...new Set(duplicated)] };
  }

  const declared = payload.phases.map((p) => p.id);
  for (const phase of payload.phases) {
    if (phase.after.some((a) => a.phaseId === phase.id)) {
      return { rule: 'after_self', phaseId: phase.id };
    }
    const unknown = [...new Set(phase.after.map((a) => a.phaseId))].filter((id) => !seen.has(id));
    if (unknown.length > 0) {
      return { rule: 'after_unknown', phaseId: phase.id, unknown, known: declared };
    }
  }

  const cycle = findCycle(payload);
  return cycle === null ? null : { rule: 'after_cycle', cycle };
};

// P4 — told, not inferred (req §12). The model may not claim a design that
// never ran, nor ignore one that did.
//
// A backstop now (pipeline-efficiency #9b): on a submit the contract's
// `normalise` copies this very context value into the payload
// (`server-filled.ts`), so it guards the FILLED flag and fires only if the
// filler were wrong — or on a hand-written `result.json`.
const designToldRule: Rule = (payload, ctx) =>
  payload.designWasSkipped === ctx.designWasSkipped
    ? null
    : { rule: 'design_told', claimed: payload.designWasSkipped, actual: ctx.designWasSkipped };

// P5 — a phase revisits risks the design actually registered (req §35).
// When design was skipped there is no register at all, which is a different
// mistake and gets a different sentence.
const riskRule: Rule = (payload, ctx) => {
  const known = new Set(ctx.riskIds);
  for (const phase of payload.phases) {
    const referenced = [...new Set(phase.revisitsRisks)];
    if (referenced.length === 0) continue;
    if (ctx.designWasSkipped) {
      return { rule: 'risk_without_design', phaseId: phase.id, ids: referenced };
    }
    // A design ran but registered nothing to revisit. That is not the same
    // as a phantom risk id: an interactive design, or one that predates the
    // structured contract, records no register at all, and "we failed to
    // look" is not evidence the reference is invented. Being TOLD there is
    // no design (above) is different — that one still rejects.
    if (ctx.riskIds.length === 0) continue;
    const unknown = referenced.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return { rule: 'risk_unknown', phaseId: phase.id, unknown, known: ctx.riskIds };
    }
  }
  return null;
};

// P6 — every `checkAt: 'planning'` condition lands in a phase, and no phase
// claims a condition the review never raised (req §18). No conditions makes
// this a no-op, which is the skip path.
const conditionRule: Rule = (payload, ctx) => {
  const placed = new Set(payload.phases.flatMap((p) => p.addressesConditions));
  const unplaced = ctx.planningConditions.map((c) => c.id).filter((id) => !placed.has(id));
  if (unplaced.length > 0) return { rule: 'condition_unplaced', unplaced };

  const known = ctx.planningConditions.map((c) => c.id);
  const knownSet = new Set(known);
  for (const phase of payload.phases) {
    const unknown = [...new Set(phase.addressesConditions)].filter((id) => !knownSet.has(id));
    if (unknown.length > 0) {
      return { rule: 'condition_phantom', phaseId: phase.id, unknown, known };
    }
  }
  return null;
};

const GATE_RULES: Rule[] = [
  satisfiesRule,
  thinnestSliceRule,
  orderingRule,
  designToldRule,
  riskRule,
  conditionRule,
];

// The first cycle found in the `after` graph, as the path that closes it
// (`P1 → P2 → P1`). Null when the ordering runs one way.
function findCycle(payload: SubmitPlanningTriageInput): string[] | null {
  const edges = new Map(payload.phases.map((p) => [p.id, p.after.map((a) => a.phaseId)]));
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

  for (const phase of payload.phases) {
    const cycle = walk(phase.id);
    if (cycle !== null) return cycle;
  }
  return null;
}

// The corrective deny voice ("…, then re-submit") — rendered at the edge so
// the rules above stay data.
export function renderPlanningTriageFinding(finding: PlanningTriageFinding): string {
  switch (finding.rule) {
    case 'satisfies_unknown': {
      return `Phase ${finding.phaseId} satisfies requirement id(s) that do not exist: ${finding.unknown.join(', ')}. Use ids from the assessment and the design's derived requirements (${finding.known.join(', ') || 'none recorded'}), then re-submit.`;
    }
    case 'thinnest_not_first': {
      return `thinnestSlice names ${finding.named}, but the first phase is ${finding.first} — the thinnest end-to-end slice IS the first phase. Reorder the phases so ${finding.named} comes first, or name ${finding.first}, then re-submit.`;
    }
    case 'thinnest_depends': {
      return `The first phase ${finding.phaseId} waits on ${finding.after.join(', ')} — the thinnest end-to-end slice cannot depend on anything. Drop its after entries, or move the dependent work into a later phase, then re-submit.`;
    }
    case 'phase_id_duplicate': {
      return `Phase ids must be unique — duplicated: ${finding.duplicated.join(', ')}. Give every phase its own id, then re-submit.`;
    }
    case 'after_unknown': {
      return `Phase ${finding.phaseId} waits on phase id(s) that were never declared: ${finding.unknown.join(', ')}. Reference phases from this submission (${finding.known.join(', ')}), then re-submit.`;
    }
    case 'after_self': {
      return `Phase ${finding.phaseId} lists itself in after — a phase cannot follow itself. Remove that entry, then re-submit.`;
    }
    case 'after_cycle': {
      return `The phase ordering contains a cycle: ${finding.cycle.join(' → ')}. Break it so the after graph runs one way, then re-submit.`;
    }
    case 'design_told': {
      return finding.actual
        ? `designWasSkipped is false, but no design ran for this CR — the router said so, and it is not yours to infer. Echo designWasSkipped: true and slice the phases from the requirements alone, then re-submit.`
        : `designWasSkipped is true, but a design DID run for this CR — the router said so, and it is not yours to infer. Echo designWasSkipped: false and work from the design documents, then re-submit.`;
    }
    case 'risk_without_design': {
      return `Phase ${finding.phaseId} revisits risk id(s) ${finding.ids.join(', ')}, but no design ran, so there is no risk register to revisit. Clear revisitsRisks, then re-submit.`;
    }
    case 'risk_unknown': {
      return `Phase ${finding.phaseId} revisits risk id(s) that are not in the design's risk register: ${finding.unknown.join(', ')}. Use ids from the register (${finding.known.join(', ') || 'it recorded none'}), then re-submit.`;
    }
    case 'condition_unplaced': {
      return `Review condition(s) ${finding.unplaced.join(', ')} are checked at planning and land in no phase. Add each id to the addressesConditions of the phase that discharges it, then re-submit.`;
    }
    case 'condition_phantom': {
      return `Phase ${finding.phaseId} addresses condition id(s) the review never raised: ${finding.unknown.join(', ')}. The conditions checked at planning are ${finding.known.join(', ') || 'none'} — fix the ids, then re-submit.`;
    }
  }
}
