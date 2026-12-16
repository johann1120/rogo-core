// `design.trace` — what a level's delivery names of its parent level is there (design-levels-adoption
// 6.1, principle 2 of design-levels: each level builds on the one before and traces what it adds
// back to it). ONE check for every level whose declaration names a parent (`LevelDefinition.parent`):
// the level's gate says what its delivery references and the parent's ids, by kind; the check knows
// no level and no field. The detailed design names the architect's components (files → P-ids) and
// interfaces (interface and data-model changes `realises: I<n>`); the planner's phases name the
// detailed design's files.
//
// Two findings, per kind of id:
//
//   trace_unknown   a part names an id its parent does not have — the child added structure the
//                   parent never decided: an open question to the parent's level, never an id of
//                   its own
//   trace_missing   a part that must trace to the parent names none of that kind, while the parent
//                   has some
//
// A kind the parent has NO ids of is skipped (6.6): a detailed design on a high-level design
// approved before the architect named interfaces has nothing to realise, and is not told it should.
//
// ADVISORY (principle 9): a new check never refuses. What it finds is recorded on the delivery
// (`recorded-checks.ts`) and shown to the level's reviewer, who weighs it; it is promoted to
// blocking only once the run record shows it never false-flags. A refusal for the same fact that
// predates it — the detailed design's `dd_component_unknown`, its risk and D-id resolutions — keeps
// its own blocking effect in its own gate.
//
// Pure: no I/O, no clock.

import type { Check, CheckResult } from '../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../doer-reviewer/check.js';

/** One part of a delivery and the ids of one kind it names of its parent. */
export interface TraceReference {
  // What kind of parent id it names (`component`, `interface`, `file`) — a key of the parent's ids.
  readonly kind: string;
  // The part, as a revise and a reviewer name it (`file src/a.ts`, `interfaceChanges Retry route`).
  readonly part: string;
  // The parent ids it names; [] when it names none.
  readonly ids: readonly string[];
  // Whether the part must name at least one: a part that may stand alone (a data-model change no
  // interface carries) is checked only for what it names.
  readonly required: boolean;
}

export interface TraceDelivery {
  readonly references: readonly TraceReference[];
}

export interface TraceContext {
  // The parent level's id, for the finding's voice.
  readonly parentLevel: string;
  // The parent's ids by kind; null when no parent delivery is on record — nothing is checked.
  readonly parentIds: Readonly<Record<string, readonly string[]>> | null;
}

export type TraceFinding =
  | { rule: 'trace_unknown'; kind: string; parentLevel: string; entries: string[]; known: string[] }
  | { rule: 'trace_missing'; kind: string; parentLevel: string; parts: string[] };

export const traceCheck: Check<TraceDelivery, TraceContext, TraceFinding> = {
  id: 'design.trace',
  describe:
    "every id the delivery names of its parent level is the parent's, and every part that must trace to the parent names one — an id the parent lacks is an open question to it",
  mode: 'advisory',
  run: (delivery, ctx) => traceResultOf(delivery, ctx),
};

function traceResultOf(delivery: TraceDelivery, ctx: TraceContext): CheckResult<TraceFinding> {
  const parentIds = ctx.parentIds;
  if (parentIds === null) return { checkId: traceCheck.id, findings: [], items: [] };
  const known = new Map(Object.entries(parentIds).filter(([, ids]) => ids.length > 0));
  // Only the kinds the parent has ids of are looked at.
  const references = delivery.references.filter((reference) => known.has(reference.kind));
  const flagged = new Map<string, string[]>();
  const findings: TraceFinding[] = [];
  for (const kind of new Set(references.map((reference) => reference.kind))) {
    const ofKind = references.filter((reference) => reference.kind === kind);
    const ids = new Set(known.get(kind));
    const entries: string[] = [];
    const unknownParts: string[] = [];
    for (const reference of ofKind) {
      const unknown = [...new Set(reference.ids)].filter((id) => !ids.has(id));
      if (unknown.length === 0) continue;
      entries.push(`${reference.part} → ${unknown.join(', ')}`);
      unknownParts.push(reference.part);
    }
    if (entries.length > 0) {
      flag(flagged, unknownParts, 'trace_unknown');
      findings.push({
        rule: 'trace_unknown',
        kind,
        parentLevel: ctx.parentLevel,
        entries,
        known: [...ids],
      });
    }
    const missing = ofKind
      .filter((reference) => reference.required && reference.ids.length === 0)
      .map((reference) => reference.part);
    if (missing.length > 0) {
      flag(flagged, missing, 'trace_missing');
      findings.push({ rule: 'trace_missing', kind, parentLevel: ctx.parentLevel, parts: missing });
    }
  }
  return {
    checkId: traceCheck.id,
    findings,
    items: itemsOf(
      'part',
      references.map((reference) => reference.part),
      flagged,
    ),
  };
}
