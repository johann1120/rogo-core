// Document selector (doc-catalog Phase 2) — which documents reach which
// activity for this CR. Pure and synchronous, the
// `design-decision-driven-governance/relevance.ts` discipline: prod and fake
// route through the same functions, so retrieval is reproducible and a gate
// can be tested against it.
//
//   reaches(doc, activity, cr) =
//        (doc.activities has a key for activity ∨ concerns intersect)
//    AND (functionalAreas ∩ cr areas+meeting ≠ ∅     or empty)
//    AND (paths reach the changed files               or empty)
//    AND (requestKinds ∋ cr.kind                      or empty)
//    AND (minRigor satisfied                          or unset)
//    NOT  excludeActivities has a key for activity    (evaluated last, wins)
//
// An axis left EMPTY admits everything; an axis the CR cannot answer yet
// (no diff, no classification) also admits — the committed profile is the
// SUPERSET. Each activity's slice re-applies `paths` against the files its
// run is at, once they are known (`documentPaths` on the activity
// definition, resolved in `resolve.ts` — pipeline-efficiency #12a).

import type { CompiledDocument, DocumentSeverity, Rigor } from '@rogo/api-schemas';
import { RIGOR_ORDER } from '@rogo/api-schemas';
import { isUnder } from '@rogo/api-schemas/primitives';

import { listedItemStages } from '../obligation-ledger/extract.js';
import type { ObligationStage } from '../obligation-ledger/stage.js';
import { carriesStage } from '../obligation-ledger/stage.js';

// What the selector needs to know about the CR. `null` on an axis means the
// fact does not exist yet (unclassified, no diff) — never "empty".
export interface DocumentCrFacts {
  // Analyst-classified area ids, EXPANDED by the caller to every functional
  // area that meets one — ancestors and descendants, plus their former ids
  // (`resolve.ts`, functional-area-hierarchy 2.2, 2.4): a document on `api`
  // reaches a CR classified `api-persistence`, and the reverse.
  areas: string[] | null;
  // The files the change touches, repo-root-relative: the plan file's or the
  // working tree's for an activity that declares `documentPaths`, null for
  // the superset and for every activity before the files are known.
  changedPaths: string[] | null;
  requestKind: string | null;
  // The process floor the area map declares for this CR's scope.
  rigor: Rigor | null;
}

// The narrow view of an ActivityTypeDefinition the selector needs (interface
// segregation — nobody hands the selector agent config or contracts).
export interface DocumentActivityFacts {
  type: string;
  role: string;
  concerns: readonly string[];
  // The stage of the level this activity belongs to (design-levels-adoption 3.4,
  // `activityDocumentFacts`): its obligation list keeps only the items untagged or tagged with it.
  // Absent: no stage — every item. It never decides which documents reach the activity; it
  // ranks the ones that do (`selectForActivity`).
  obligationStage?: ObligationStage;
}

// No cap: every document that applies to the change reaches the activity, and nothing is thrown
// away (architecture-base-documents 1.5). Keeping the load balanced is `/rogo-documents`'
// grooming — each binding document's cost weighed against its worth — never a forced limit.
export interface DocumentSelection {
  delivered: CompiledDocument[];
}

// `draft` delivers but binds nothing — the safe bootstrap path for a fresh
// catalog. Severity consumers must use THIS, never the authored field.
export function effectiveSeverity(doc: CompiledDocument): DocumentSeverity {
  return doc.status === 'draft' ? 'info' : doc.severity;
}

// Deprecated and superseded documents are history, not guidance.
export function isDeliverable(doc: CompiledDocument): boolean {
  return doc.status === 'active' || doc.status === 'draft';
}

export function documentReaches(
  doc: CompiledDocument,
  activity: DocumentActivityFacts,
  cr: DocumentCrFacts,
): boolean {
  if (!isDeliverable(doc)) return false;
  // Exclusion is evaluated last in spirit but cheapest first in code: one
  // exclusion beats six inclusions and survives a roster change.
  if (keyMatchesActivity(doc.excludeActivities, activity)) return false;

  const explicitlyAddressed = keyMatchesActivity(Object.keys(doc.activities), activity);
  const concernsIntersect = doc.concerns.some((concern) => activity.concerns.includes(concern));
  if (!explicitlyAddressed && !concernsIntersect) return false;

  return crAxesAdmit(doc, cr);
}

// The CR-wide axes alone — what `design_triage` resolves the superset with
// (union on WHO is deliberately not applied there).
export function crAxesAdmit(doc: CompiledDocument, cr: DocumentCrFacts): boolean {
  if (
    doc.functionalAreas.length > 0 && // An unclassified CR admits area-scoped documents: superset semantics.
    cr.areas !== null &&
    !doc.functionalAreas.some((area) => cr.areas?.includes(area))
  ) {
    return false;
  }
  if (!pathsAdmit(doc, cr.changedPaths)) return false;
  if (
    doc.requestKinds.length > 0 &&
    cr.requestKind !== null &&
    !doc.requestKinds.includes(cr.requestKind as (typeof doc.requestKinds)[number])
  ) {
    return false;
  }
  if (doc.minRigor !== undefined) {
    // Binds only where the area map declares that floor: no declared rigor
    // means the document does not apply.
    if (cr.rigor === null) return false;
    if (RIGOR_ORDER.indexOf(cr.rigor) < RIGOR_ORDER.indexOf(doc.minRigor)) return false;
  }
  return true;
}

// Whether a document is scoped by anything a change can fall outside of —
// paths, functional areas or request kinds. An unscoped document applies
// wherever it is delivered: its `not_applicable` row is refused
// (`conformance-rule.ts`), its prompt entry says so (`render.ts`), and a
// blocking one is flagged by the lint (`lint.ts`). One predicate for all
// three, so they cannot disagree on what "scoped" means.
export function hasScope(
  doc: Pick<CompiledDocument, 'paths' | 'functionalAreas' | 'requestKinds'>,
): boolean {
  return doc.paths.length > 0 || doc.functionalAreas.length > 0 || doc.requestKinds.length > 0;
}

// `paths` / `excludePaths` are LITERAL DIRECTORY PREFIXES for v1, no globs
// (`read_scope` set the idiom — no matcher exists in this repo). Exclude
// always wins: the document applies if SOME changed file is inside `paths`
// (or paths is empty) and NOT inside `excludePaths`. Inside is `isUnder`:
// the prefix itself or below it, `''` and `.` the whole repository.
function pathsAdmit(doc: CompiledDocument, changedPaths: string[] | null): boolean {
  if (doc.paths.length === 0 && doc.excludePaths.length === 0) return true;
  // Files not known yet (design time): the superset admits; an activity
  // whose files are known re-applies this with them.
  if (changedPaths === null) return true;
  return changedPaths.some(
    (filePath) =>
      (doc.paths.length === 0 || doc.paths.some((prefix) => isUnder(filePath, prefix))) &&
      !doc.excludePaths.some((prefix) => isUnder(filePath, prefix)),
  );
}

// An `activities` / `excludeActivities` token matches by exact type or role.
function keyMatchesActivity(keys: readonly string[], activity: DocumentActivityFacts): boolean {
  return keys.includes(activity.type) || keys.includes(activity.role);
}

// The `activities` keys a document's `answeredInWork` is read for (in-session-doer-validation
// Q1): a design or a plan says its answer, so it cites its own rendered work. Never the coder —
// a changed file cannot show "nothing".
export const WORK_ANSWERING_KEYS: readonly string[] = ['designer', 'planner'];

/** Whether this activity answers a work-answered document in its own work. */
export function answersInWork(activity: DocumentActivityFacts): boolean {
  return keyMatchesActivity(WORK_ANSWERING_KEYS, activity);
}

// Severity desc → narrowest scope → id. "Narrowest" = more constrained
// axes: a document scoped to one area and three paths outranks a repo-wide
// one of the same severity, because the author aimed it at exactly this
// change.
const SEVERITY_RANK: Record<DocumentSeverity, number> = { blocking: 0, advisory: 1, info: 2 };

export function orderDocuments(docs: CompiledDocument[]): CompiledDocument[] {
  return docs.toSorted(
    (a, b) =>
      SEVERITY_RANK[effectiveSeverity(a)] - SEVERITY_RANK[effectiveSeverity(b)] ||
      scopeBreadth(a) - scopeBreadth(b) ||
      a.id.localeCompare(b.id),
  );
}

function scopeBreadth(doc: CompiledDocument): number {
  let constrained = 0;
  if (doc.functionalAreas.length > 0) constrained += 1;
  if (doc.paths.length > 0) constrained += 1;
  if (doc.requestKinds.length > 0) constrained += 1;
  if (doc.minRigor !== undefined) constrained += 1;
  return -constrained; // more constrained sorts first
}

/**
 * Everything one activity receives, ordered. Deterministic: same catalog, same facts, same
 * selection — that is what lets author and reviewer be scored against the same bytes.
 *
 * Within each severity, documents are ordered in tiers, each keeping the order above
 * (review-gate-robustness 4a): first a document listing an item tagged with the activity's own
 * `obligationStage` (design-levels-adoption 3.4) — written for this level by name — then the
 * documents addressed to this activity or its role, then those an upstream producer claimed, then
 * the rest. Nothing is cut (architecture-base-documents 1.5); the order is what the prompt reads
 * first.
 */
export function selectForActivity(
  docs: CompiledDocument[],
  activity: DocumentActivityFacts,
  cr: DocumentCrFacts,
  claimed: ReadonlySet<string> = new Set(),
): DocumentSelection {
  const stage = activity.obligationStage;
  const itemStages = new Map(docs.map((doc) => [doc.id, listedItemStages(doc)]));
  const stagesOf = (doc: CompiledDocument) => itemStages.get(doc.id) ?? [];
  const tier = (doc: CompiledDocument): number => {
    if (carriesStage(stagesOf(doc), stage)) return 0;
    if (keyMatchesActivity(Object.keys(doc.activities), activity)) return 1;
    return claimed.has(doc.id) ? 2 : 3;
  };
  // `toSorted` is stable, so within a severity and tier the order is `orderDocuments`'.
  const delivered = orderDocuments(
    docs.filter((doc) => documentReaches(doc, activity, cr)),
  ).toSorted(
    (a, b) =>
      SEVERITY_RANK[effectiveSeverity(a)] - SEVERITY_RANK[effectiveSeverity(b)] ||
      tier(a) - tier(b),
  );
  return { delivered };
}
