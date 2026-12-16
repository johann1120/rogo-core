// Typed readers over `GateContextInput.priorOutputs` — the ONE place that
// knows how each upstream activity stores what it produced.
//
// Why this exists: every `buildGateContext` was re-deriving the same facts by
// hand, and each copy had to remember which key an upstream activity stores
// its accepted payload under. Three copies of that trivia is three chances
// to read the wrong key and silently gate against an empty world — the
// failure mode where a phantom requirement id passes because "we failed to
// look" looks exactly like "there is nothing there".
//
// The request intake has TWO shapes on record, and both are read here:
//   `{ submitted: <SubmitAssessmentInput> }`  — the interactive assessment
//       (`persist-assessment.ts`), every intake record written before
//       `request_intake@1` shipped;
//   `{ payload: <SubmitAssessmentInput>, ...hoisted }`  — the structured
//       contract, what every intake writes from then on.
// A CR that started intake on the old shape is still in flight when the new
// one lands, so a gate downstream of either must read both — through the
// one reader, never by hand.
//
// Pure and synchronous: prior outputs are already assembled by the gatherer
// before the run. Nothing here does I/O.

import {
  type AnalysisKind,
  DETAILED_DESIGN_DELIVERY,
  readDeliveryExtensionParts,
  readDeliveryPayloads,
  SOLUTION_DESIGN_DELIVERY,
} from '@rogo/api-schemas';

import { parseLocator } from '../../../shared/core/domain/citation/index.js';
import type { ArchitectDelivery, DetailedDesignDelivery } from '../doer-reviewer/contract.js';

export type PriorOutputs = Readonly<Record<string, Record<string, unknown>>>;

// One record's read, kept while the record's top-level keys and values are the ones it was read
// from. A gate context reads the same prior output many times over (each `priorPayload` caller,
// each gate that builds one), and a whole-record read per field cost the gate contexts more than
// all their own work. Every answer kept here is a top-level value of the record, in either layout
// (the payload, `submitted`, the verdict copy, an extension part), held by reference as the
// reader hands it; so an unchanged top level gives the same answer, and a record whose top level
// changed — a key added, removed or replaced — is read again.
interface KeptRead<V> {
  readonly entries: readonly (readonly [string, unknown])[];
  readonly value: V;
}

function readOnce<V>(read: (output: Record<string, unknown>) => V) {
  const kept = new WeakMap<Record<string, unknown>, KeptRead<V>>();
  return (output: Record<string, unknown>): V => {
    const known = kept.get(output);
    if (known !== undefined && sameTopLevel(output, known.entries)) return known.value;
    const value = read(output);
    kept.set(output, { entries: Object.entries(output), value });
    return value;
  };
}

function sameTopLevel(
  output: Record<string, unknown>,
  entries: readonly (readonly [string, unknown])[],
): boolean {
  const keys = Object.keys(output);
  if (keys.length !== entries.length) return false;
  return entries.every(
    ([key, value], at) => keys.at(at) === key && Object.is(Reflect.get(output, key), value),
  );
}

// Through the delivery reader: the stored payload, else the draft's `submitted` (the record's own
// key) — never the prose developer's `fileChanges` the doer chain also reads.
const storedPayloadOf = readOnce((output): unknown => {
  const read = readDeliveryPayloads(output, 'doer');
  return read.payloads.stored ?? read.record['submitted'];
});

// The submitted payload of an upstream activity, whichever key it lands under.
// `payload` is the structured-contract key; `submitted` is the interactive
// intake's (see the header — both intake shapes are live). Returns an empty
// object when the activity did not run — callers distinguish "did not run"
// from "ran and recorded nothing" through the ids they read.
export function priorPayload<T extends object = Record<string, unknown>>(
  priorOutputs: PriorOutputs,
  activityType: string,
): Partial<T> {
  // eslint-disable-next-line security/detect-object-injection -- activity type from the seeded catalog, into a gatherer-built map
  const output = priorOutputs[activityType];
  if (output === undefined) return {};
  return storedPayloadOf(output) ?? {};
}

// A hoisted routing field an upstream activity computed for downstream use
// (planning triage's `uncoveredRequirementIds`). Hoisted fields sit BESIDE
// the payload, never inside it — they are computed by code, not submitted.
export function priorField(
  priorOutputs: PriorOutputs,
  activityType: string,
  field: string,
): unknown {
  // eslint-disable-next-line security/detect-object-injection -- activity type and field name are caller literals, into a gatherer-built map
  return priorOutputs[activityType]?.[field];
}

function ids(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => (entry as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === 'string');
}

// What the intake recorded — or the fact that it recorded nothing. The
// assessment schema requires at least one requirement, so an intake that
// hands back none did not run, ran degraded, or belongs to a pipeline with
// no intake at all; it never "accepted an empty set". This is the ONE read
// of the intake's requirement set: every gate reaches it through here.
export type IntakeRequirements = { known: true; ids: string[] } | { known: false };

export function readIntakeRequirements(prior: PriorOutputs): IntakeRequirements {
  const recorded = ids(priorPayload(prior, 'request_intake')['requirements']);
  return recorded.length === 0 ? { known: false } : { known: true, ids: recorded };
}

// R-ids the intake assessment recorded; none when the set is unknown.
export function intakeRequirementIds(priorOutputs: PriorOutputs): string[] {
  const intake = readIntakeRequirements(priorOutputs);
  return intake.known ? intake.ids : [];
}

// What a design level reads of the design triage (inventory §7.5: one reader for the architect and
// the detailed design): its depth — HOISTED to the top level by the triage contract's `toOutput`,
// where the workflow branches on it, so that is where it is read — and, off its payload, the points
// it must cover, the analyses it demands (each kind once) and the places it said the work is (each
// must-cover point's and risk's location, a locator read for its path, each once). A design level
// never runs without a triage: a missing or unknown depth means the workflow wired the wrong step,
// so it fails loud rather than invent a depth the gate would then enforce against the model.
export interface DesignTriageFacts {
  depth: 'minimal' | 'full';
  mustCover: { id: string; point: string }[];
  requiredAnalyses: AnalysisKind[];
  locations: string[];
}

export function designTriageFacts(
  priorOutputs: PriorOutputs,
  requirer: 'solution_design' | 'detailed_design',
): DesignTriageFacts {
  const depth = priorOutputs['design_triage']?.['depth'];
  if (depth !== 'minimal' && depth !== 'full') {
    throw new TypeError(
      `${requirer} requires the design_triage prior output with a hoisted depth of ` +
        `'minimal' or 'full' — it never runs without a triage. Got: ${JSON.stringify(depth)}`,
    );
  }
  const payload = priorPayload<{
    mustCover: { id: string; point: string; location?: string }[];
    requiredAnalyses: { kind: AnalysisKind }[];
    risks: { location?: string }[];
  }>(priorOutputs, 'design_triage');
  const mustCover = payload.mustCover ?? [];
  return {
    depth,
    mustCover: mustCover.map((item) => ({ id: item.id, point: item.point })),
    requiredAnalyses: [...new Set((payload.requiredAnalyses ?? []).map((entry) => entry.kind))],
    locations: [
      ...new Set(
        [...mustCover, ...(payload.risks ?? [])]
          .map((entry) => entry.location)
          .filter((location): location is string => location !== undefined && location !== '')
          .map((location) => parseLocator(location).path ?? location),
      ),
    ],
  };
}

// THE requirement-membership rule, stated once and applied by every gate
// that checks payload-named requirement ids against the recorded set —
// design triage's split slices, planning triage's `satisfies`, solution
// design's coverage, plan review's out-of-scope acceptances:
//
//   requirement set unknown → skip the membership check;
//   requirement set known   → reject every named id nobody recorded.
//
// The set is unknown when it is EMPTY: `readIntakeRequirements` hands back
// no ids exactly when the intake recorded none, and a design that never ran
// derives none, so an empty universe means nothing upstream recorded a
// single requirement id. "We failed to look" is not evidence an id is
// invented — the intake gate's `knownAreaIds` precedent (no map, no check).
// Rejecting instead would turn a degraded intake into a correction the model
// cannot satisfy, because there is no id it could have used.
//
// Returns the named ids outside the set (deduped, in payload order), or null
// when every id is known or the check cannot run. The caller shapes that
// into its own finding, so each gate keeps its own corrective sentence.
export function unknownRequirementIds(
  named: Iterable<string>,
  requirementIds: readonly string[],
): string[] | null {
  if (requirementIds.length === 0) return null;
  const known = new Set(requirementIds);
  const unknown = [...new Set(named)].filter((id) => !known.has(id));
  return unknown.length === 0 ? null : unknown;
}

// D-ids the design derived. Empty when no design ran, and equally empty when
// an interactive or pre-contract design recorded none — the caller decides
// whether that difference matters (usually it does not: an empty universe
// means "cannot check", not "the reference is invented").
export function designDerivedIds(priorOutputs: PriorOutputs): string[] {
  return ids(priorPayload(priorOutputs, 'solution_architect')['derivedRequirements']);
}

// Ids in the design's risk register.
export function designRiskIds(priorOutputs: PriorOutputs): string[] {
  return ids(priorPayload(priorOutputs, 'solution_architect')['risks']);
}

// Where the triage said the work is: the `location` of every mustCover point
// and every risk, as the file it names (`parseLocator`: a trailing
// `:line[:col]`, `#section` or `— note` is not part of it; a location that
// names no repo path is kept as written). The seeds for "which folders near
// this change does no area govern".
export function triageLocations(priorOutputs: PriorOutputs): string[] {
  const payload = priorPayload<{
    mustCover: { location?: unknown }[];
    risks: { location?: unknown }[];
  }>(priorOutputs, 'design_triage');
  const entries = [...(payload.mustCover ?? []), ...(payload.risks ?? [])];
  return [
    ...new Set(
      entries
        .map((entry) => (entry as { location?: unknown } | null)?.location)
        .filter((location): location is string => typeof location === 'string' && location !== '')
        .map((location) => parseLocator(location).path ?? location),
    ),
  ];
}

// The functional areas the design proposed adding to the code map, hoisted
// by the design contract's `toOutput` (architect-grooms-the-code-map). The
// commit step's scope verdict counts code landing in one of these as
// expected: the intake classified the CR before the area existed, and the
// area exists on the branch only because this design put it there.
export function designProposedAreas(priorOutputs: PriorOutputs): string[] {
  const design = priorOutputs['solution_architect'];
  if (design === undefined) return [];
  return hoistedIds(designProposedAreasOf(design));
}

// The architect pair's extension part (`ArchitectDelivery`), either layout.
const designProposedAreasOf = readOnce((design): unknown => {
  const parts: Pick<ArchitectDelivery, 'proposedAreas'> = readDeliveryExtensionParts(
    design,
    'doer',
    { extension: SOLUTION_DESIGN_DELIVERY },
  );
  return parts.proposedAreas;
});

// The detailed design's files (_plans/mvp-rework/07-design-split.md), hoisted by its contract's
// `toOutput`: each with its status and the functional areas it lands in. What the planner places
// in phases. Empty when no detailed design ran, or a malformed hoist.
export interface DetailedDesignFileFact {
  path: string;
  status: 'existing' | 'new' | 'removed';
  areas: string[];
}

export function detailedDesignFiles(priorOutputs: PriorOutputs): DetailedDesignFileFact[] {
  const files = detailedDesignDelivery(priorOutputs)?.files;
  if (!Array.isArray(files)) return [];
  return files.flatMap((entry: unknown) => {
    const file = entry as { path?: unknown; status?: unknown; areas?: unknown } | null;
    const status = file?.status;
    if (
      typeof file?.path !== 'string' ||
      (status !== 'existing' && status !== 'new' && status !== 'removed')
    ) {
      return [];
    }
    return [{ path: file.path, status, areas: hoistedIds(file.areas) }];
  });
}

// The functional areas the detailed design lands in — its files' and its other artifacts' —
// hoisted as one union with `unmapped` left out. What a change request's overlap, design currency
// and permissions read.
export function detailedDesignAreas(priorOutputs: PriorOutputs): string[] {
  return hoistedIds(detailedDesignDelivery(priorOutputs)?.areas);
}

// The detailed design's prior output read as its pair's delivery (a prior output carries no
// contract id, so its declaration is named); null when none ran.
function detailedDesignDelivery(
  priorOutputs: PriorOutputs,
): { readonly files: unknown; readonly areas: unknown } | null {
  const detail = priorOutputs['detailed_design'];
  return detail === undefined ? null : detailedDesignPartsOf(detail);
}

// The detailed design pair's extension parts (`DetailedDesignDelivery`), either layout.
const detailedDesignPartsOf = readOnce((detail) => {
  const read: Pick<DetailedDesignDelivery, 'files' | 'areas'> = readDeliveryExtensionParts(
    detail,
    'doer',
    { extension: DETAILED_DESIGN_DELIVERY },
  );
  return { files: read.files, areas: read.areas };
});

// Assessment R-ids + design-derived D-ids: the requirement universe a plan is
// judged against. They enter identically by design (design-stage req §33).
export function requirementUniverse(priorOutputs: PriorOutputs): string[] {
  return [...intakeRequirementIds(priorOutputs), ...designDerivedIds(priorOutputs)];
}

export interface ReviewCondition {
  id: string;
  condition: string;
}

// The design review's conditions for one checkpoint. They live beside the
// string verdict on `structuredVerdict` (machinery §5.5), not in the payload.
export function reviewConditions(
  priorOutputs: PriorOutputs,
  reviewActivityType: string,
  checkAt: string,
): ReviewCondition[] {
  // eslint-disable-next-line security/detect-object-injection -- activity type from the seeded catalog, into a gatherer-built map
  const review = priorOutputs[reviewActivityType];
  // The review's verdict as its record holds it (the `structuredVerdict` copy, the payload in the
  // delivery layout).
  const verdict = ((review === undefined ? null : verdictOnlyOf(review)) ?? {}) as {
    conditions?: { id?: unknown; condition?: unknown; checkAt?: unknown }[];
  };
  return (verdict.conditions ?? [])
    .filter((c) => c.checkAt === checkAt)
    .filter(
      (c): c is { id: string; condition: string } =>
        typeof c.id === 'string' && typeof c.condition === 'string',
    )
    .map((c) => ({ id: c.id, condition: c.condition }));
}

const verdictOnlyOf = readOnce(
  (review): unknown => readDeliveryPayloads(review, 'reviewer').payloads.verdictOnly,
);

// Ids read back from a hoisted string-array field. Anything that is not an
// array of strings reads as empty — a malformed hoist must not crash a gate.
export function hoistedIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}
