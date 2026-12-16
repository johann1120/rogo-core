// The `submit_design` gate (§1.4) — the rules a schema cannot express, as an
// ordered list of pure checks. Numbered after §1.4; rule 10 (the citation-
// dispute check) went with the §1.5 validation loop it served, and rule 6 is
// the whole of the citation check: every cited path exists and a cited line is
// inside its file (6), and every symbol a citation names occurs in its file (6b).
//
// Same shape as the triage and intake gates: each rule returns a typed
// FINDING (data, unit-testable) and one edge function renders it into the
// corrective deny voice the model self-repairs from. EVERY rule is asked and
// every finding is reported in the one denial (design-gate-one-round): a
// gate that stopped at the first failing rule cost a headless architect
// eight full resubmits — one rule per round, the whole payload each time —
// and its context budget with them. Nothing here touches
// I/O: everything the rules read — the triage verdict, the requirement
// universe, the worktree's listing, the decision store's ids — was assembled
// into the gate context before the run started, which is what keeps this
// function pure, synchronous, and testable with fixtures alone. Two things are
// read live, and both have to be. `ctx.draft`: what the run recorded
// mid-flight is exactly what a snapshot taken before it cannot know. And
// `ctx.citedContents`: which files a submission names is known only once it
// is submitted, so the contract's `prepareGate` reads them just before this
// gate runs (design-review-convergence 5.3) — the gate still only reads data.

import type { AnalysisKind, CompiledAreaIndex } from '@rogo/api-schemas';
import { COMPONENT_KINDS, LEGACY_DESIGN_FIELDS } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';
import type { DocumentConformanceGateContext } from '../../../../governance/core/obligation-ledger/conformance-rule.js';
import type { SubmittedBy } from '../../../../governance/core/obligation-ledger/obligation-ledger-rule.js';
import type { CoChangeReport } from '../../../../governance/core/ports/CoChangeIndex.port.js';
import type { CitationSources, Listing } from '../../../../shared/core/domain/citation/index.js';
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
import type { AdoptedAssumption } from '../../domain/adopted-assumptions.js';
import type { HighLevelDesignFinding } from '../../domain/high-level-design.js';
import { checkHighLevelDesign } from '../../domain/high-level-design.js';
import { CHECKS_THE_ENGINE_RUNS, checkOf } from '../../levels/checks.js';
import { LEVEL_REGISTRY } from '../../levels/registry.js';
import type { ReviewProtocolGateContext } from '../../review-protocol/adapter.js';
import type { ReviseBase } from '../../review-protocol/revise-base.js';
import {
  type GateFinding,
  gateFindingsOf,
  gateReasonOf,
} from '../../structured-contract/gate-findings.js';
import type { AreaPlacementFinding, IncomingFunctionalAreaList } from './checks/area-placement.js';
import type { InterfaceFinding } from './checks/interfaces.js';
import type { CoverageFinding } from './checks/requirement-coverage.js';
import type { RegistryEntry } from './derived.js';
import { mergeDecisions, registryFromDecisions, withDeclaredRegistry } from './derived.js';
import type { SharedDesignFinding } from './design-rules.js';
import { analysesFinding, citedPathsToRead, uniqueCitations } from './design-rules.js';
import { architectLevel } from './level.js';
import type {
  Citation,
  ContradictionFlag,
  RecordDesignDecisionInput,
  SubmitDesignInput,
} from './schema.js';
import { UNMAPPED_AREA } from './schema.js';

// What the gate asks of the run's draft. Structural on purpose: the rules
// stay pure and know nothing about `DesignSessionState`'s persistence half,
// and a fixture can satisfy this with two functions.
export interface DesignDraftView {
  decisions(): RecordDesignDecisionInput[];
  contradictionFlags(): ContradictionFlag[];
}

export interface DesignGateContext {
  // From the design_triage output (prior_output). `requiredAnalyses` stays in
  // the DEMANDER's id space; rule 4 resolves each to its payload key through
  // ANALYSIS_PAYLOAD_KEY, so nobody hand-writes 'failureMatrix' twice.
  triage: {
    depth: 'minimal' | 'full';
    // The triage's decision points WITH their ids (`C1`, `C2`, …): the echo
    // is matched by id first, so an agent that copies the id from the
    // triage verdict never has to reproduce the point's wording verbatim.
    mustCover: MustCoverPoint[];
    requiredAnalyses: AnalysisKind[];
  };
  // R-ids from the intake's requirements; empty when no set was recorded,
  // which the shared membership rule reads as "cannot check".
  requirementIds: string[];
  // THIS RUN's draft, bound by `bindDraft` right after the tools are built.
  // A live reference, never a copy: `record_design_decision` fires DURING the
  // run, so a context holding the arrays it snapshotted beforehand would
  // always judge a submit against zero recorded decisions — and then reject
  // the very payload the submit tool asks for ("recorded decisions are merged
  // in for you"). Until the bind it is the draft `buildGateContext` hydrated
  // from the record, which is what a finalize or Null host judges against.
  draft: DesignDraftView;
  // The worktree's typed listing (`snapshotWorktree`), taken once before the
  // run — precomputed precisely so the gate stays pure and sync. Null: it
  // could not be taken, and rule 6 refuses nothing on it: "we failed to look"
  // is not evidence a path is missing.
  listing: Listing | null;
  // The worktree the cited files are read from, by the contract's
  // `prepareGate` just before this gate runs. NOT read by any rule — the rules
  // read `citedContents`, which the hook fills from it. Absent = nothing is
  // read: no cited line is range-checked and every symbol goes unchecked.
  worktreeRoot?: string;
  // What `prepareGate` read for THIS submission (design-review-convergence
  // 5.3), by normalised path: each file a cited line or a non-proposed
  // `symbol` needs the bytes of, and each cited path the listing cannot tell
  // about (`citedPathsToRead`). A read that failed for a reason that is not
  // the doer's — no map, a path the map does not hold, an unread entry — is
  // "not checked": rules 6 and 6b skip it, never "passed" and never a denial.
  citedContents?: CitationSources['contents'];
  knownDecisionMemoryIds: string[];
  // The CR docs dir, repo-relative (`_rogo/change-requests/CR-<n>-<slug>`): where the documents
  // this submit renders land, so the ledger can count them as citable
  // (`answersObligations.citablePaths`). Absent: none is.
  crDocsDirRel?: string;
  // The delivered `_rogo` document profile + what the conformance rule needs
  // to judge rows against it (doc-catalog Phase 5). Its `pathExists` is the
  // TRI-STATE variant — null means "not checked", never "passed". The rows are judged by the
  // obligation ledger's rule, which the submit gate appends by the contract's
  // `answersObligations` (design-review-convergence 7.6) — no rule below reads it.
  documents: DocumentConformanceGateContext;
  // Who is submitting (`GateContextInput.submittedBy`); read by the ledger rule only.
  submittedBy?: SubmittedBy;
  // The review protocol's view of this run (design-review-convergence 8.3): the gate's threads
  // before it, built by the engine; read by the protocol rule only.
  reviewProtocol?: ReviewProtocolGateContext;
  // A revise's base and failed list (obligation-list-review-and-scoped-revision 3.2), copied from
  // `GateContextInput.revise` — read by the merge and the scope rule (`revise-base.ts`).
  revise?: ReviseBase;
  // The repository's code map, compiled once before the run
  // (architect-grooms-the-code-map). The same compile the brief was rendered
  // from, so the areas the architect was shown are the areas its placements
  // are judged against. No central list and no policy file at all = no map
  // (`format: 'none'`), and every placement rule skips — the intake gate's
  // precedent. The format also says where a proposal would be written.
  areaIndex: CompiledAreaIndex;
  // The CR's functional area list as it stands before this submit (15-functional-domain-gates):
  // intake's revision, or a later stage's, or a person's. `gated`: the CR has an intake revision
  // — every rule that is new with the list skips a CR without one (a CR from before 15). Absent or
  // null: no list (a test host, a CR from before 15).
  incomingList?: IncomingFunctionalAreaList | null;
  // NOT read by any rule below. The mechanism hands this same context to the
  // renderer and to `toOutput` (machinery §1.3), and §1.6's document set
  // legitimately reports facts the payload cannot carry. Grouped under one
  // key so the boundary between "what the gate judges" and "what the
  // documents report" stays obvious rather than dissolving into a god object.
  presentation: DesignPresentationContext;
}

// The CR's functional area list, as the area-placement check reads it (`checks/area-placement.ts`).
export type { IncomingFunctionalAreaList } from './checks/area-placement.js';
export { droppedSilently } from './checks/area-placement.js';

export interface MustCoverPoint {
  id: string;
  point: string;
}

export interface DesignPresentationContext {
  // The design revision the workflow is on (req §19) — null until the step
  // table seeds it, and the summary says so rather than inventing a "1".
  revision: number | null;
  // Advisory only (req §34): rendered for the reviewer and handed to the
  // critic, never a denial. A hard gate on a heuristic would teach the model
  // to pad its component list — the exact failure req §5 exists to kill.
  coChange: CoChangeReport;
  // The requester questions Rogo answered with the triage's stated assumption
  // (pipeline-efficiency #13), read off the triage record. Listed in the
  // design's Assumptions section, where a reviewer who thinks one is wrong
  // comments; the payload never carries them, so a person's `result.json`
  // renders them too.
  adoptedAssumptions: AdoptedAssumption[];
}

export type DesignGateFinding =
  // The rules shared with the detailed design (`design-rules.ts`).
  | SharedDesignFinding
  | { rule: 'depth_mismatch'; claimed: string; demanded: string }
  // Rule 6c — a whole design's component with no citation (the schema defaults the list since the
  // split, _plans/mvp-rework/07-design-split.md).
  | { rule: 'component_uncited'; components: string[] }
  // `architect.requirement-coverage` (`checks/requirement-coverage.ts`).
  | CoverageFinding
  | { rule: 'must_cover_missing'; items: string[] }
  | { rule: 'must_cover_unplaced'; items: string[] }
  | { rule: 'do_nothing_count'; count: number }
  | { rule: 'alternative_thin'; ids: string[] }
  | { rule: 'derived_duplicate'; ids: string[] }
  | { rule: 'derived_orphan'; entries: string[] }
  | { rule: 'supersedes_unknown'; ids: string[]; known: string[] }
  | { rule: 'contradiction_unresolved'; byDecisionId: string; decisionMemoryId: string }
  // Rule 14 — the high-level design (_plans/high-level-design/plan.md, 6.2).
  | { rule: 'component_key_missing'; components: string[] }
  // Each entry is a key and the components sharing it: `P1 (Entry point, Formatter)`.
  | { rule: 'component_key_duplicate'; entries: string[] }
  | { rule: 'component_kind_missing'; components: string[] }
  | { rule: 'high_level_missing' }
  // The shared high-level design checks (`core/domain/high-level-design.ts`), every one of them
  // folded into this one finding: a rule returns at most one, and the checks return a list.
  | { rule: 'high_level_design'; findings: HighLevelDesignFinding[] }
  // Rules 13 and 15 — the code map and the CR functional area list: `architect.area-placement`
  // (`checks/area-placement.ts`).
  | AreaPlacementFinding
  // `architect.interfaces` (`checks/interfaces.ts`) — advisory: recorded, never rendered as a
  // refusal.
  | InterfaceFinding;

export type { CitedSymbol } from './design-rules.js';

type Rule = (payload: SubmitDesignInput, ctx: DesignGateContext) => DesignGateFinding | null;

// Every rule is asked; every finding is rendered; ONE denial carries them all.
// Within a rule the first finding still wins — a rule's later checks usually
// presuppose its earlier ones (membership after presence) — but across rules
// the findings are independent, and that is where the serial rounds came
// from. A single finding is returned bare, so the voice of one complaint is
// unchanged; several are numbered under one instruction to fix them all.
export function designGateReason(
  payload: SubmitDesignInput,
  ctx: DesignGateContext,
): string | null {
  return gateReasonOf(designGateFindings(payload, ctx));
}

// The same judgement, typed: each finding's rule as its code
// (design-review-convergence 1.1).
export function designGateFindings(
  payload: SubmitDesignInput,
  ctx: DesignGateContext,
): GateFinding[] {
  return gateFindingsOf(
    stepFindings(GATE_STEPS, judgedDesign(payload, ctx), ctx),
    renderDesignGateFinding,
  );
}

/**
 * The design as the gate judges it and the documents and the record keep it: the submitted
 * payload with every recorded decision merged in (`withRecordedDecisions`) and, on a revise, the
 * fields its base carries that a submit no longer has (`withCarriedFields`).
 */
export function judgedDesign(
  payload: SubmitDesignInput,
  ctx: Pick<DesignGateContext, 'draft' | 'revise'>,
): SubmitDesignInput {
  return withCarriedFields(withRecordedDecisions(payload, ctx.draft.decisions()), ctx);
}

// The interface and data-model changes, the verification and the analyses are no longer the
// architect's (design-levels-adoption 5.2): the submit schema has none of them. A revise of a
// design delivered before carries its base's (plan 6.6) — exactly the base's, so a revise of an
// old design keeps them and is judged, rendered and stored with them, and one of a new design
// never gains them. A base from before `interfaces` that the revise gave none keeps having none,
// so it renders the sections it rendered, and its redline moves nothing it did not change. A run
// that is no revise is left as it is: a stored design read back keeps what it was stored with.
const LEGACY_FIELDS: ReadonlySet<string> = new Set(LEGACY_DESIGN_FIELDS);

export function withCarriedFields(
  payload: SubmitDesignInput,
  ctx: Pick<DesignGateContext, 'revise'>,
): SubmitDesignInput {
  const base = ctx.revise?.basePayload;
  if (!isRecord(base)) return payload;
  const carried = LEGACY_DESIGN_FIELDS.flatMap((field) => {
    const value: unknown = Reflect.get(base, field);
    return value === undefined ? [] : [[field, value] as const];
  });
  const noInterfaces = base['interfaces'] === undefined && payload.interfaces?.length === 0;
  const sent = Object.keys(payload).filter((key) => LEGACY_FIELDS.has(key));
  if (carried.length === 0 && sent.length === 0 && !noInterfaces) return payload;
  const rest = Object.fromEntries(
    Object.entries(payload).filter(
      ([key]) => !LEGACY_FIELDS.has(key) && !(noInterfaces && key === 'interfaces'),
    ),
  );
  // The base was read with the stored schema (`ReviseBase.basePayload`): its values are the
  // stored shape's.
  return { ...rest, ...Object.fromEntries(carried) } as SubmitDesignInput;
}

// The payload as the gate, the renderers and the persisted output see it:
// every decision recorded through `record_design_decision` is present whether
// or not the submit repeated it. The recorded set is the durable one — it was
// persisted the moment each decision was made — so a submit that names only
// what it has not yet recorded is complete, not incomplete. A decision the
// submit DOES repeat wins over the recorded copy (it is the later word).
//
// The derived-requirement registry is recomputed from that decision set
// (`derived.ts`), so it can never disagree with the decisions it is the union
// of — not even when a decision is recorded after the submit that the engine
// re-judges at the end of the run.
export function withRecordedDecisions(
  payload: SubmitDesignInput,
  recorded: readonly RecordDesignDecisionInput[],
): SubmitDesignInput {
  const decisions = mergeDecisions(payload.decisions, recorded);
  const derivedRequirements = withDeclaredRegistry(
    registryFromDecisions(decisions),
    payload.derivedRequirements,
  );
  if (
    decisions.length === payload.decisions.length &&
    sameRegistry(derivedRequirements, payload.derivedRequirements)
  ) {
    return payload;
  }
  return { ...payload, decisions, derivedRequirements };
}

function sameRegistry(a: readonly RegistryEntry[], b: readonly RegistryEntry[]): boolean {
  return a.length === b.length && a.every((entry, index) => sameEntry(entry, b.at(index)));
}

function sameEntry(entry: RegistryEntry, other: RegistryEntry | undefined): boolean {
  return (
    other?.id === entry.id &&
    other.fromDecisionId === entry.fromDecisionId &&
    other.rationale === entry.rationale &&
    JSON.stringify(other.statement) === JSON.stringify(entry.statement)
  );
}

// ── 1. depth echo ──────────────────────────────────────────────────────────
// The designer may not quietly downgrade its own ceremony.
const depthRule: Rule = (payload, ctx) =>
  payload.depth === ctx.triage.depth
    ? null
    : { rule: 'depth_mismatch', claimed: payload.depth, demanded: ctx.triage.depth };

// ── 2. coverage (req §6) — computed, never asserted ────────────────────────
// `architect.requirement-coverage`, a registered check (`checks/requirement-coverage.ts`); its
// place in the step list below is this rule's.

// ── 3. mustCover echo ──────────────────────────────────────────────────────
// The triage named the decision points this design owes an answer to; the
// echo says WHERE each one was answered, so a reviewer can go and look.
const mustCoverRule: Rule = (payload, ctx) => {
  const whereOf = (point: MustCoverPoint): string | undefined =>
    payload.mustCoverEcho.find((entry) => echoMatches(entry, point))?.where.trim();
  const missing = ctx.triage.mustCover.filter((point) => whereOf(point) === undefined);
  if (missing.length > 0) {
    return { rule: 'must_cover_missing', items: missing.map((point) => pointLabel(point)) };
  }

  const unplaced = ctx.triage.mustCover.filter((point) => whereOf(point) === '');
  return unplaced.length > 0
    ? { rule: 'must_cover_unplaced', items: unplaced.map((point) => pointLabel(point)) }
    : null;
};

// By id when the echo carries one, by text otherwise — and the text may be
// the point alone or the `C1 — point` line as the triage document prints it.
function echoMatches(
  entry: { id?: string | undefined; item: string },
  point: MustCoverPoint,
): boolean {
  const id = entry.id?.trim() ?? '';
  if (id !== '' && sameMustCoverId(id, point.id)) return true;
  const item = normalize(entry.item);
  return item === normalize(point.point) || item === normalize(`${point.id} ${point.point}`);
}

// The id comparison the echo is matched by — shared with `normalise`, which
// fills an echo row's point from the triage point its id names.
export function sameMustCoverId(a: string, b: string): boolean {
  const left = normalize(a);
  return left !== '' && left === normalize(b);
}

function pointLabel(point: MustCoverPoint): string {
  return `${point.id} — ${point.point}`;
}

// ── 4. demanded analyses (req §28) ─────────────────────────────────────────
// Presence for what the triage demanded, plus the shape rules that make an analysis an analysis
// rather than a table with holes in it (`design-rules.ts`, shared with the detailed design). A
// whole design resolves its red cells against its own registers. A high-level design
// (`altitude: 'high'`) leaves the analyses to the detailed design, which resolves them against
// this design's registers.
const analysesRule: Rule = (payload, ctx) =>
  isHighLevel(payload)
    ? null
    : analysesFinding(payload.analyses, ctx.triage.requiredAnalyses, {
        risks: payload.risks.map((risk) => risk.id),
        derived: payload.derivedRequirements.map((requirement) => requirement.id),
      });

// A high-level design (_plans/mvp-rework/07-design-split.md): its files, analyses and
// verification are the detailed design's. Absent: a whole design from before the split.
function isHighLevel(payload: SubmitDesignInput): boolean {
  return payload.altitude === 'high';
}

// ── 5. alternatives (req §4, full only) ────────────────────────────────────
// Zod already floors the count. What it cannot see is the do-nothing split
// and the crude equal-elaboration floor — a three-word alternative next to a
// three-paragraph one is a straw man wearing an alternative's name. Whether
// the reasoning is honest is the critic's judgment; the gate only refuses the
// mechanical tell.
const alternativesRule: Rule = (payload) => {
  if (payload.depth !== 'full') return null;
  const doNothing = payload.alternatives.filter((alternative) => alternative.isDoNothing);
  if (doNothing.length !== 1) return { rule: 'do_nothing_count', count: doNothing.length };

  const real = payload.alternatives.filter((alternative) => !alternative.isDoNothing);
  const sizes = real.map((alternative) => ({
    id: alternative.id,
    size: alternative.approach.join(' ').length + alternative.whyRejected.join(' ').length,
  }));
  const longest = Math.max(...sizes.map((entry) => entry.size));
  const thin = sizes.filter((entry) => entry.size * 2 < longest).map((entry) => entry.id);
  return thin.length > 0 ? { rule: 'alternative_thin', ids: thin } : null;
};

// ── 6, 6b. citations resolve (req §5, design-review-convergence 5.3) ───────
// `design.locator-resolve`, a registered check shared with the detailed design
// (`checks/locator-resolve.ts`): every cited path in the worktree listing taken before the run, a
// cited line inside its file (D16), every named symbol in its file outside a comment. Whether the
// justification is TRUE is the design reviewer's judgment, never the gate's.

// ── 6c. a whole design grounds every component ─────────────────────────────
// The schema used to demand a citation per component (req §5); since the split it defaults the
// list, because a high-level design cites no files. A design that is not `altitude: 'high'` —
// every design from before the split — is still held to one per component, here.
const componentCitedRule: Rule = (payload) => {
  if (isHighLevel(payload)) return null;
  const uncited = payload.components
    .filter((component) => component.citations.length === 0)
    .map((component) => component.name);
  return uncited.length === 0 ? null : { rule: 'component_uncited', components: uncited };
};

// The paths `prepareGate` reads for this payload's citations, so rules 6 and
// 6b find the bytes a cited line or a named symbol needs (`citedPathsToRead`).
export function citedPaths(
  payload: SubmitDesignInput,
  listing: Listing | null,
  cap: number,
): string[] {
  return citedPathsToRead(collectCitations(payload), listing, cap);
}

// Every citation the payload makes, deduped: components, interface and
// data-model changes, the cited numbers behind capacity math, and the
// failure matrix's grounded behaviours. ONE traversal, so a new citation
// site cannot be checked in one place and missed in another.
export function collectCitations(payload: SubmitDesignInput): Citation[] {
  return uniqueCitations([
    ...payload.components.flatMap((component) => component.citations),
    // A design stored before 5.2 alone carries these (design-levels-adoption).
    ...(payload.interfaceChanges ?? []).flatMap((change) => change.citations),
    ...(payload.dataModelChanges ?? []).flatMap((change) => change.citations),
    ...(payload.analyses?.capacityMath ?? []).flatMap((line) =>
      line.inputs.map((input) => input.source),
    ),
    ...(payload.analyses?.failureMatrix ?? []).flatMap((cell) => cell.citations ?? []),
  ]);
}

// ── 7. decisions superset — retired ────────────────────────────────────────
// A decision recorded mid-run cannot vanish from the deliverable, and it no
// longer can: `withRecordedDecisions` merges the recorded set into the
// payload before any rule runs, so a submit that leaves a recorded decision
// out is completed rather than refused. Asking the model to retype what it
// had already recorded was one of the rounds this gate used to cost.

// ── 8. derived-requirement registry (req §33) ──────────────────────────────
// A decision's consequence is tracked like any other requirement, which means
// it exists once, in one registry, pointing back at the decision that made it.
// "Every declared one is registered" is no longer a check: the registry the
// gate judges is computed from the decisions (`withRecordedDecisions`), so it
// holds every one by construction. What is left is what construction cannot
// settle — one D-id declared twice, and an entry the payload registered by
// itself naming a decision that is not there.
const derivedRegistryRule: Rule = (payload) => {
  const duplicates = payload.derivedRequirements
    .map((entry) => entry.id)
    .filter((id, index, ids) => ids.indexOf(id) !== index);
  if (duplicates.length > 0) return { rule: 'derived_duplicate', ids: [...new Set(duplicates)] };

  const decisionIds = new Set(payload.decisions.map((decision) => decision.id));
  const orphans = payload.derivedRequirements
    .filter((entry) => !decisionIds.has(entry.fromDecisionId))
    .map((entry) => `${entry.id} → ${entry.fromDecisionId}`);
  return orphans.length > 0 ? { rule: 'derived_orphan', entries: orphans } : null;
};

// ── 9. supersede enforcement (req §24) ─────────────────────────────────────
// A decision may only supersede one somebody actually made, and a flagged
// contradiction is settled either by superseding it or by withdrawing the
// decision — never by resubmitting the same payload unchanged.
const supersedesRule: Rule = (payload, ctx) => {
  const known = new Set(ctx.knownDecisionMemoryIds);
  const unknown = [
    ...new Set(
      payload.decisions
        .map((decision) => decision.supersedes)
        .filter((id): id is string => id !== undefined)
        .filter((id) => !known.has(id)),
    ),
  ];
  if (unknown.length > 0) {
    return { rule: 'supersedes_unknown', ids: unknown, known: ctx.knownDecisionMemoryIds };
  }
  for (const flag of ctx.draft.contradictionFlags()) {
    const decision = payload.decisions.find((entry) => entry.id === flag.byDecisionId);
    if (decision === undefined) continue; // withdrawn — that is a resolution
    if (decision.supersedes !== flag.decisionMemoryId) {
      return {
        rule: 'contradiction_unresolved',
        byDecisionId: flag.byDecisionId,
        decisionMemoryId: flag.decisionMemoryId,
      };
    }
  }
  return null;
};

// ── 11. assumptions explicit (req §2) — zod's, not the gate's ──────────────
// `designAssumptionsSchema` is a discriminated union on `none`, so silence is
// already unrepresentable. There is deliberately no rule here.

// ── 12. verification (req §§26–27) ─────────────────────────────────────────
// `design.requirement-verification`, a registered check shared with the detailed design
// (`checks/requirement-verification.ts`). A high-level design leaves it to the detailed design,
// which owes one per id these components satisfy: it claims none here.

// ── 13, 15. the code map and the CR functional area list ───────────────────
// `architect.area-placement`, a registered check (`checks/area-placement.ts`).

// ── 14. the high-level design (_plans/high-level-design/plan.md, 6.2) ──────
// The schema keeps `highLevel` and each component's `key` and `kind` optional,
// so a design recorded before them still parses; these rules demand them of a
// submission. They cannot tell a live submission from a recorded one re-judged
// through the same gate: a design recorded before them is refused once and
// its run redone. Accepted, with no exemption (plan 6.2, Notes).
//
// Three rules, because a rule returns one finding and these are independent:
// keys (present, then unique), kinds, and the high-level design itself
// (present, then the shared checks of `core/domain/high-level-design.ts`
// against the keys the components carry).
const componentKeyRule: Rule = (payload) => {
  const unkeyed = payload.components.filter((component) => component.key === undefined);
  if (unkeyed.length > 0) {
    return { rule: 'component_key_missing', components: unkeyed.map((c) => c.name) };
  }
  const byKey = new Map<string, string[]>();
  for (const component of payload.components) {
    if (component.key === undefined) continue;
    byKey.set(component.key, [...(byKey.get(component.key) ?? []), component.name]);
  }
  const shared = [...byKey].filter(([, names]) => names.length > 1);
  return shared.length === 0
    ? null
    : {
        rule: 'component_key_duplicate',
        entries: shared.map(([key, names]) => `${key} (${names.join(', ')})`),
      };
};

const componentKindRule: Rule = (payload) => {
  const kindless = payload.components.filter((component) => component.kind === undefined);
  return kindless.length === 0
    ? null
    : { rule: 'component_kind_missing', components: kindless.map((c) => c.name) };
};

const highLevelDesignRule: Rule = (payload) => {
  if (payload.highLevel === undefined) return { rule: 'high_level_missing' };
  const componentKeys = payload.components
    .map((component) => component.key)
    .filter((key): key is string => key !== undefined);
  return highLevelDesignGateFinding(
    checkHighLevelDesign(payload.highLevel, { componentKeys, at: 'highLevel' }),
  );
};

// `architect.interfaces` — advisory (design-levels-adoption 5.1): never a refusal; its result is
// recorded on the delivery for the reviewer.
const INTERFACES_STEP: GateStep<SubmitDesignInput, DesignGateContext, DesignGateFinding> =
  checkStep(
    checkOf('architect.interfaces'),
    (payload) => payload,
    () => null,
  );

// The gate: the architect's own rules and, in their places, the registered checks its level holds
// it to (`levels/architect.ts`) — every step asked, every finding kept, in this order.
const GATE_STEPS: readonly GateStep<SubmitDesignInput, DesignGateContext, DesignGateFinding>[] =
  levelGateSteps(
    architectLevel,
    [
      ruleStep(depthRule),
      checkStep(
        checkOf('architect.requirement-coverage'),
        (payload) => payload,
        (_payload, ctx) => ctx,
      ),
      ruleStep(mustCoverRule),
      ruleStep(analysesRule),
      ruleStep(alternativesRule),
      checkStep(
        checkOf('design.locator-resolve'),
        (payload) => collectCitations(payload),
        (_payload, ctx) => ctx,
      ),
      ruleStep(componentCitedRule),
      ruleStep(derivedRegistryRule),
      ruleStep(supersedesRule),
      checkStep(
        checkOf('design.requirement-verification'),
        (payload) => ({
          claimed: isHighLevel(payload)
            ? []
            : payload.components.flatMap((component) => component.satisfies),
          verification: payload.verification ?? [],
          openQuestions: payload.openQuestions,
        }),
        () => null,
      ),
      checkStep(
        checkOf('architect.area-placement'),
        (payload) => payload,
        (_payload, ctx) => ctx,
      ),
      ruleStep(componentKeyRule),
      ruleStep(componentKindRule),
      ruleStep(highLevelDesignRule),
      INTERFACES_STEP,
    ],
    CHECKS_THE_ENGINE_RUNS,
  );

/** The registered checks this gate runs, in its order (held to `architectLevel.checks`). */
export const ARCHITECT_GATE_CHECK_IDS: readonly string[] = gateCheckIds(GATE_STEPS);

/**
 * What a delivery's record keeps of its checks (design-levels-adoption 1.2, 5.1;
 * plan-review-on-the-shared-doer-reviewer-base 4.1): every check step's full result, blocking and
 * advisory, clear items included, run by the gate's own step on the payload the gate judged — the
 * result the reviewer is shown (`recorded-checks.ts`). The engine's two (`obligation-ledger`,
 * `claims`) are recorded beside them by the obligation step (`outputOf`).
 */
export function designRecordedChecks(
  payload: SubmitDesignInput,
  ctx: DesignGateContext,
): RecordedCheck[] {
  return recordedChecksOf(
    checkResultsOf(GATE_STEPS, judgedDesign(payload, ctx), ctx),
    (id) => LEVEL_REGISTRY.checksOf(architectLevel.id).find((check) => check.id === id),
    (finding) => (finding as DesignGateFinding).rule,
  );
}

// The corrective deny voice ("…, then re-submit") — rendered at the edge so
// the rules above stay data. Rule 13's findings render in their own switch:
// one switch for every rule would pass the size a reader can hold.
export function renderDesignGateFinding(finding: DesignGateFinding): string {
  return isCodeMapFinding(finding) ? renderCodeMapFinding(finding) : renderCoreFinding(finding);
}

type CodeMapFinding = Extract<
  DesignGateFinding,
  {
    rule:
      | 'map_proposal_duplicate'
      | 'map_proposal_collides'
      | 'map_proposal_old_format'
      | 'map_proposal_features'
      | 'map_proposal_dir_invalid'
      | 'map_proposal_dir_governed'
      | 'map_proposal_folder_fields'
      | 'map_proposal_parent_unknown'
      | 'map_amend_unknown'
      | 'map_proposal_parent_cycle'
      | 'map_amend_lowers_floor'
      | 'area_missing'
      | 'area_unknown'
      | 'map_proposal_unused'
      | 'component_functional_area_unlisted'
      | 'functional_area_unmapped_left'
      | 'functional_area_dropped_silently';
  }
>;

function isCodeMapFinding(finding: DesignGateFinding): finding is CodeMapFinding {
  return (
    finding.rule.startsWith('map_') ||
    finding.rule.startsWith('area_') ||
    finding.rule.includes('functional_area')
  );
}

function renderCoreFinding(finding: Exclude<DesignGateFinding, CodeMapFinding>): string {
  switch (finding.rule) {
    case 'depth_mismatch': {
      return `depth '${finding.claimed}' does not match the triage verdict '${finding.demanded}'. The triage sets the ceremony; submit at '${finding.demanded}', then re-submit.`;
    }
    case 'coverage_gap': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} neither satisfied by a component nor in notAddressed. Every requirement gets an answer — cover it or say why you will not, then re-submit.`;
    }
    case 'coverage_double': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} both satisfied by a component and listed in notAddressed. Pick one, then re-submit.`;
    }
    case 'coverage_unknown': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} not requirement ids anybody recorded. Use ids from the assessment or the D-ids your decisions declare (${list(finding.known)}), then re-submit.`;
    }
    case 'must_cover_missing': {
      return `The triage demanded these decision points and the design does not echo them: ${finding.items.join('; ')}. Add each to mustCoverEcho — copy its id into \`id\` and name the doc/section that covers it in \`where\` — then re-submit.`;
    }
    case 'must_cover_unplaced': {
      return `mustCoverEcho names ${finding.items.join('; ')} but leaves \`where\` empty. Say which document and section answers each one, then re-submit.`;
    }
    case 'analysis_missing': {
      return `The triage demanded the '${finding.kind}' analysis; \`analyses.${finding.key}\` is empty. Do the analysis and record its rows, then re-submit.`;
    }
    case 'failure_matrix_incomplete': {
      return `The failure matrix lists '${finding.dependency}' but answers only some of its modes — missing: ${finding.missing.join(', ')}. Every dependency owes a behaviour for every mode, then re-submit.`;
    }
    case 'resolution_unknown_risk': {
      return `An analysis resolves a red cell as accepted_risk ${finding.ids.join(', ')}, which ${plural(finding.ids, 'is', 'are')} not in the risk register (${list(finding.known)}). Register the risk, then re-submit.`;
    }
    case 'resolution_unknown_derived': {
      return `An analysis resolves a red cell as derived_requirement ${finding.ids.join(', ')}, which no decision declares (declared: ${list(finding.known)}). Declare each in the derivedRequirements of the decision that spawned it — record_design_decision, or that decision in \`decisions\` — then re-submit.`;
    }
    case 'do_nothing_count': {
      return `A full design weighs exactly one do-nothing alternative; this one has ${String(finding.count)}. Mark the do-nothing option \`isDoNothing: true\` and no other, then re-submit.`;
    }
    case 'alternative_thin': {
      return `Alternative(s) ${finding.ids.join(', ')} carry less than half the elaboration of the longest one. An alternative you did not actually work through is a straw man — elaborate it or drop it, then re-submit.`;
    }
    case 'citation_path_missing': {
      return `Cited path(s) do not exist in the worktree: ${finding.paths.join(', ')}. Cite files you actually read, then re-submit.`;
    }
    case 'citation_line_past_end': {
      const named = finding.citations
        .map(
          (citation) =>
            `${citation.path}:${String(citation.line)} (the file has ${String(citation.lineCount)} line${citation.lineCount === 1 ? '' : 's'})`,
        )
        .join('; ');
      return `Cited line(s) are past the end of their file: ${named}. Cite a line the file has — read it again for the number — or drop the line and cite the file, then re-submit.`;
    }
    case 'citation_symbol_missing': {
      const named = finding.citations
        .map((citation) => `\`${citation.symbol}\` in ${citation.path}`)
        .join('; ');
      return `Cited symbol(s) do not occur in the cited file outside a comment: ${named}. Grep for each one: cite the file that actually defines or emits it, spelled exactly as the code spells it — or, if this design introduces it, mark that citation \`proposed: true\` — then re-submit.`;
    }
    case 'derived_duplicate': {
      return `Derived requirement id(s) ${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} declared more than once across your decisions. A D-id belongs to exactly one decision — give each obligation its own id, then re-submit.`;
    }
    case 'derived_orphan': {
      return `derivedRequirements entr${finding.entries.length === 1 ? 'y' : 'ies'} ${finding.entries.join(', ')} name a decision that is not in this payload. Declare each in the derivedRequirements of the decision that spawned it instead, then re-submit.`;
    }
    case 'supersedes_unknown': {
      return `decisions supersede id(s) that do not exist: ${finding.ids.join(', ')}. Supersede only decisions in _rogo/decisions/ (${list(finding.known)}), then re-submit.`;
    }
    case 'contradiction_unresolved': {
      return `${finding.byDecisionId} contradicts accepted decision ${finding.decisionMemoryId} (flagged); add supersedes: '${finding.decisionMemoryId}' or withdraw the decision, then re-submit.`;
    }
    case 'verification_missing': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} satisfied by a component with no verification entry. Say how each will be shown satisfied — or, if you cannot classify it, raise an open question naming the requirement — then re-submit.`;
    }
    case 'component_uncited': {
      return `${quotedNames(finding.components)} ${plural(finding.components, 'cites', 'cite')} no code. Ground every component in code you actually read — at least one citation each, with what the cited code does — then re-submit.`;
    }
    case 'component_key_missing': {
      return `${quotedNames(finding.components)} ${plural(finding.components, 'has', 'have')} no \`key\`. Give every component its own key — P1, P2, … in the order the components are listed — which the high-level design's views name it by, then re-submit.`;
    }
    case 'component_key_duplicate': {
      return `More than one component has the same \`key\`: ${finding.entries.join('; ')}. Give each component its own key — P1, P2, … in the order listed — and name them that way in \`highLevel.views\`, then re-submit.`;
    }
    case 'component_kind_missing': {
      return `${quotedNames(finding.components)} ${plural(finding.components, 'has', 'have')} no \`kind\`. Give every component its runtime role — one of ${COMPONENT_KINDS.join(', ')} — then re-submit.`;
    }
    case 'high_level_missing': {
      return "The design has no `highLevel`. Add the high-level design: `profile` (the change's `shape` and `scale`), a one-sentence `headline`, and the 0–3 `views` that best show a reviewer what changes, naming components only by their keys — then re-submit.";
    }
    case 'high_level_design': {
      return renderHighLevelDesignFinding(finding.findings);
    }
    // Advisory today: recorded for the reviewer, never a refusal. Worded for the day it is
    // promoted.
    case 'interface_endpoint_unknown': {
      return `${finding.entries.join('; ')}: ${plural(finding.entries, 'an interface names', 'interfaces name')} a component the design does not have (components: ${list(finding.known)}). An interface's \`from\` is a component's key and its \`to\` one too or 'external' — fix the key or add the component, then re-submit.`;
    }
  }
}

function quotedNames(names: readonly string[]): string {
  return names.map((name) => `'${name}'`).join(', ');
}

// The shared checks' findings as one: null when there are none.
export function highLevelDesignGateFinding(
  findings: readonly HighLevelDesignFinding[],
): DesignGateFinding | null {
  return findings.length === 0 ? null : { rule: 'high_level_design', findings: [...findings] };
}

// One bullet per finding; each message already says what to fix and where.
function renderHighLevelDesignFinding(findings: readonly HighLevelDesignFinding[]): string {
  const [only] = findings;
  if (findings.length === 1 && only !== undefined) return `${only.message} Then re-submit.`;
  return [
    `The high-level design fails ${String(findings.length)} checks. Fix each, then re-submit:`,
    ...findings.map((finding) => `- ${finding.message}`),
  ].join('\n');
}

function renderCodeMapFinding(finding: CodeMapFinding): string {
  switch (finding.rule) {
    case 'area_missing': {
      return `${finding.components.join(', ')} ${plural(finding.components, 'names', 'name')} no \`areas\`. This repository has a code map: every component names the functional area(s) it lands in — ids the map declares, ids your mapProposal adds, or ['${UNMAPPED_AREA}'] alone — then re-submit.`;
    }
    case 'area_unknown': {
      const declared = finding.known.filter((id) => id !== UNMAPPED_AREA);
      if (declared.length === 0) {
        return `${finding.entries.join(', ')} ${plural(finding.entries, 'names', 'name')} a functional area, but this repository's code map declares none yet — neither its central list (\`_rogo/functional-area-list.yaml\`) nor its folder policies define one (a per-functional-area \`functional-areas.yaml\` from an older format, or a doc, is not the map). Place each component in ['${UNMAPPED_AREA}'], or add the functional area in mapProposal (kind: 'add') and place the component there, then re-submit.`;
      }
      return `${finding.entries.join(', ')} ${plural(finding.entries, 'names', 'name')} a functional area that is neither declared nor proposed here. Use ids from ${list(finding.known)}, at whatever depth fits, or add the functional area in mapProposal, then re-submit.`;
    }
    case 'map_proposal_unused': {
      return `mapProposal adds ${finding.ids.join(', ')} but no component lands there. A proposed functional area exists because this design puts code in it — place a component in it or drop the proposal, then re-submit. On the functional area list: place a component in each, give the entry an \`unusedReason\` saying why it is listed though no code lands in it, or drop it (\`droppedFunctionalAreas\`, with why).`;
    }
    case 'component_functional_area_unlisted': {
      return `${finding.entries.join('; ')}: ${plural(finding.entries, 'names a functional area', 'name functional areas')} that is not on \`functionalAreas\`. The list names every functional area this change reaches: add each (status 'existing', role 'touched' with the reason), then re-submit.`;
    }
    case 'functional_area_unmapped_left': {
      return `This repository has a code map, and ${finding.entries.join(', ')} still ${plural(finding.entries, 'says', 'say')} '${UNMAPPED_AREA}'. New code gets a home: place it in a declared functional area, or list a new one (status 'new', with name, purpose and parent) and place it there. Only a modified or removed component in code the map leaves unclaimed stays '${UNMAPPED_AREA}' (with '${UNMAPPED_AREA}' on the list). Then re-submit.`;
    }
    case 'functional_area_dropped_silently': {
      return `${finding.ids.join(', ')} ${plural(finding.ids, 'is', 'are')} on the incoming functional area list but neither on \`functionalAreas\` nor in \`droppedFunctionalAreas\`. Keep each one (completing it), or drop it with a reason, then re-submit.`;
    }
    default: {
      return renderProposalFinding(finding);
    }
  }
}

function renderProposalFinding(
  finding: Exclude<
    CodeMapFinding,
    {
      rule:
        | 'area_missing'
        | 'area_unknown'
        | 'map_proposal_unused'
        | 'component_functional_area_unlisted'
        | 'functional_area_unmapped_left'
        | 'functional_area_dropped_silently';
    }
  >,
): string {
  switch (finding.rule) {
    case 'map_proposal_duplicate': {
      return `mapProposal proposes ${finding.ids.join(', ')} more than once. Propose each functional area once, then re-submit.`;
    }
    case 'map_proposal_collides': {
      return `mapProposal adds ${finding.ids.join(', ')}, which the map already declares. Place components in the existing functional area, propose an amendment to it, or pick a new id, then re-submit.`;
    }
    case 'map_proposal_old_format': {
      return `This repository has no central list (\`_rogo/functional-area-list.yaml\`), so a functional area is defined in its own folder's \`_rogo/policy.yaml\`: an addition names that folder in \`dir\`, and an amendment names no \`dir\` — it patches the folder that defines the functional area. Fix: ${finding.entries.join(', ')}, then re-submit.`;
    }
    case 'map_proposal_features': {
      return `mapProposal sets features on ${finding.ids.join(', ')}, but the central list carries no features: a capability a requester would name on its own is a functional area of its own. Propose it as a child (kind: 'add' with that parent) and drop features, then re-submit.`;
    }
    case 'map_proposal_dir_invalid': {
      return `mapProposal names folder(s) the code map cannot govern: ${finding.entries.join(', ')}. A proposal's dir is repo-root-relative, inside the repository, and not a \`_rogo\`, build or dependency folder, then re-submit.`;
    }
    case 'map_proposal_dir_governed': {
      if (finding.central) {
        return `mapProposal adds a functional area in folder(s) whose policy already names one: ${finding.entries.join(', ')}. That folder's code already belongs to a functional area — place the component there, propose the new functional area with no folder of its own (it then reads its parent's files), or choose a folder no policy names an id in, then re-submit.`;
      }
      return `mapProposal adds an area in folder(s) that already carry a policy file: ${finding.entries.join(', ')}. That folder is already governed — amend the area that governs it (kind: 'amend'), or choose a folder no policy file sits in, then re-submit.`;
    }
    case 'map_proposal_folder_fields': {
      return `mapProposal sets folder fields with no folder to put them on: ${finding.entries.join('; ')}. Process labels and coversSubfolders belong to a folder's \`_rogo/policy.yaml\`: name the folder in \`dir\` (an amendment must, when its functional area has several folders or none), or leave them out, then re-submit.`;
    }
    case 'map_proposal_parent_unknown': {
      return `mapProposal names parent(s) that are neither declared nor proposed here: ${finding.entries.join(', ')}. A parent is one of ${list(finding.known)}, or is left out, then re-submit.`;
    }
    case 'map_amend_unknown': {
      return `mapProposal amends ${finding.ids.join(', ')}, which the map does not declare (${list(finding.known)}). Amend an existing functional area by its current id, or propose a new one with kind: 'add', then re-submit.`;
    }
    case 'map_proposal_parent_cycle': {
      return `mapProposal makes the hierarchy loop: ${finding.entries.join('; ')}. A functional area cannot sit under itself or one of its own descendants — pick another parent, then re-submit.`;
    }
    case 'map_amend_lowers_floor': {
      return `mapProposal lowers a floor: ${finding.entries.join('; ')}. rigor and sensitivity may only get stricter — the compiler would ignore the change. Keep the floor or raise it, then re-submit.`;
    }
  }
}

// The intake normalizer, verbatim: text equality that survives punctuation and
// casing drift between what the triage wrote and what the design echoed.
function normalize(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, ' ')
    .trim();
}

function plural(items: unknown[], one: string, many: string): string {
  return items.length === 1 ? one : many;
}

function list(items: string[]): string {
  return items.length === 0 ? 'none recorded' : items.join(', ');
}
