// The coverage gauge of one run (design-review-convergence 7.10): does the run say more `_rogo/`
// documents are needed? Three facts per CR, folded from the record. Pure.
//
//   area      each area the change was classified into (intake) or landed in (the developer's
//             `touchedAreas`), with how many `must`/`explain` obligations of a document scoped to
//             it the doers were given — none is uncovered code
//   path      each file a developer changed, likewise: a document scoped to a prefix of it, or to
//             an area that developer's change landed in
//   off_list  each stored review finding that names no obligation — a question, a suggestion, a
//   refused   blocking one a person kept — and each submit the gate refused for a blocking finding
//             naming none or naming one not disputed (`submitRejections[].codes`); grouped by area
//             and concern, a group that recurs across runs is a candidate rule
//
// A document's scope is the one its delivery recorded (`documents_delivered.scopes`); a run whose
// deliveries kept none reads `uncovered` as unknown (null), never as uncovered. Unscoped
// documents (a checklist for every review) are counted apart as `generic`: they reach every file,
// so they say nothing about whether this code is covered. Area matching is by id: a document on a
// parent area is not credited to a child here — `pnpm documents:coverage --catalog` resolves the
// area hierarchy against the code map.

import { isRecord, oneLine } from '@rogo/api-schemas/primitives';

import { lensOf } from '../../../../change-requests/core/domain/review-lenses.js';
import type { AttemptView, RecordView } from '../../run-analysis/checks/record-view.js';
import { foldedRuns } from './obligation-ledger.js';
import {
  attestedLedgersOf,
  changedPathsOf,
  classifiedAreasOf,
  type DocumentScope,
  deliveredScopesOf,
  doerListOf,
  isOwed,
  isScoped,
  obligationAttestationsOf,
  primaryAreaOf,
  refusalCodesOf,
  reviewFindingsOf,
  scopeHasPath,
  touchedAreasOf,
} from './obligation-reads.js';
import { type ActivityRun, allowed } from './reads.js';

export const OFF_LIST_REFUSAL_CODES = [
  'blocking_finding_off_list',
  'blocking_finding_not_disputed',
] as const;

export type CoverageKind =
  | 'area'
  | 'path'
  | 'off_list'
  | 'refused'
  // The CR functional area list (15-functional-domain-gates, `run.coverage@2`): an id a revision
  // added, one it dropped, and a functional area the change landed in that the last list misses.
  | 'fa_added'
  | 'fa_dropped'
  | 'fa_off_list';

export interface CoverageFact {
  kind: CoverageKind;
  key: string;
  // The step it is about: the developer for a path, the reviewer for a finding.
  activityType: string | null;
  // `classified` / `touched` for an area; null otherwise.
  source: string | null;
  area: string | null;
  // The review lens (`cost`, `security`, `ops`), else `general`; null for an area or a path.
  concern: string | null;
  // A finding's weight word, or a refusal's code.
  weight: string | null;
  detail: string | null;
  // A finding's reviewer attested a stamped list (the defect was judged against one).
  listed: boolean | null;
  // `must`/`explain` obligations of documents scoped to it; null when no scope was recorded.
  reached: number | null;
  // Those of unscoped documents, given to the same doers.
  generic: number | null;
  uncovered: boolean | null;
}

// One owed obligation's document as a doer was given it.
interface Given {
  documentId: string;
  scope: DocumentScope | null;
}

// Every owed obligation the doers were given, once per doer type, phase and obligation (a
// send-back gives the same list again), with its document's delivered scope.
function givenOf(runs: readonly ActivityRun[]): { given: Given[]; scopesKnown: boolean } {
  let scopesKnown = false;
  const given = new Map<string, Given>();
  for (const run of runs) {
    if (!allowed(run.last)) continue;
    const list = doerListOf(run.last);
    if (list === null) continue;
    const scopes = deliveredScopesOf(run.last);
    if (scopes !== null) scopesKnown = true;
    for (const obligation of list.obligations) {
      if (!isOwed(obligation)) continue;
      given.set(`${run.activityType}\n${run.last.phaseId ?? ''}\n${obligation.id}`, {
        documentId: obligation.documentId,
        scope: scopes?.get(obligation.documentId) ?? null,
      });
    }
  }
  return { given: [...given.values()], scopesKnown };
}

interface Reach {
  reached: number | null;
  generic: number | null;
  uncovered: boolean | null;
}

function reachOf(given: readonly Given[], known: boolean, covers: (g: Given) => boolean): Reach {
  if (!known) return { reached: null, generic: null, uncovered: null };
  const reached = given.filter((g) => g.scope !== null && isScoped(g.scope) && covers(g)).length;
  const generic = given.filter((g) => g.scope !== null && !isScoped(g.scope)).length;
  return { reached, generic, uncovered: reached === 0 };
}

const BLANK = {
  activityType: null,
  source: null,
  area: null,
  concern: null,
  weight: null,
  detail: null,
  listed: null,
  reached: null,
  generic: null,
  uncovered: null,
} satisfies Omit<CoverageFact, 'kind' | 'key'>;

function areaFacts(view: RecordView, runs: readonly ActivityRun[], given: Given[], known: boolean) {
  const sources = new Map<string, string>();
  for (const { area } of classifiedAreasOf(view)) sources.set(area, 'classified');
  for (const run of runs) {
    if (run.activityType !== 'developer' || !allowed(run.last)) continue;
    for (const area of touchedAreasOf(run.last))
      if (!sources.has(area)) sources.set(area, 'touched');
  }
  return [...sources.entries()].map(
    ([area, source]): CoverageFact => ({
      ...BLANK,
      kind: 'area',
      key: area,
      source,
      area,
      ...reachOf(given, known, (g) => g.scope?.functionalAreas.includes(area) === true),
    }),
  );
}

function pathFacts(runs: readonly ActivityRun[], given: Given[], known: boolean): CoverageFact[] {
  const facts = new Map<string, CoverageFact>();
  for (const run of runs) {
    if (run.activityType !== 'developer' || !allowed(run.last)) continue;
    const areas = touchedAreasOf(run.last);
    for (const path of changedPathsOf(run.last)) {
      facts.set(path, {
        ...BLANK,
        kind: 'path',
        key: path,
        activityType: run.activityType,
        area: areas.length === 1 ? (areas[0] ?? null) : null,
        ...reachOf(given, known, (g) => {
          if (g.scope === null) return false;
          if (scopeHasPath(g.scope, path)) return true;
          return g.scope.functionalAreas.some((area) => areas.includes(area));
        }),
      });
    }
  }
  return [...facts.values()];
}

// The area a finding is about: the one area of the developer change that touched its file, else
// the CR's primary area.
function areaOfFinding(runs: readonly ActivityRun[], file: string | null, primary: string | null) {
  if (file !== null) {
    for (const run of runs) {
      if (run.activityType !== 'developer' || !changedPathsOf(run.last).includes(file)) continue;
      const areas = touchedAreasOf(run.last);
      if (areas.length === 1) return areas[0] ?? primary;
    }
  }
  return primary;
}

function concernOf(activityType: string): string {
  return lensOf(activityType) ?? 'general';
}

// Each submit of the attempt the gate refused for an off-list blocking finding, once per code.
function refusedFacts(attempt: AttemptView, primary: string | null): CoverageFact[] {
  const facts: CoverageFact[] = [];
  for (const [index, codes] of refusalCodesOf(attempt).entries()) {
    for (const code of OFF_LIST_REFUSAL_CODES) {
      if (!codes.includes(code)) continue;
      facts.push({
        ...BLANK,
        kind: 'refused',
        key: `${attempt.key}/${String(index + 1)}/${code}`,
        activityType: attempt.activityType,
        area: primary,
        concern: concernOf(attempt.activityType),
        weight: code,
        listed: true,
      });
    }
  }
  return facts;
}

function findingFacts(view: RecordView, runs: readonly ActivityRun[]): CoverageFact[] {
  const primary = primaryAreaOf(view);
  const reviewers = runs.filter(
    (run) => allowed(run.last) && obligationAttestationsOf(run.last) !== null,
  );
  const offList = reviewers.flatMap((run) => {
    const listed = attestedLedgersOf(run.last).size > 0;
    return reviewFindingsOf(run.last).flatMap((finding): CoverageFact[] => {
      // Every stored finding naming no obligation; the submits refused for one are `refused`.
      if (finding.obligationId !== null) return [];
      return [
        {
          ...BLANK,
          kind: 'off_list',
          key: `${run.last.key}/${finding.id}`,
          activityType: run.activityType,
          area: areaOfFinding(runs, finding.file, primary),
          concern: concernOf(run.activityType),
          weight: finding.weight,
          detail: finding.text === '' ? null : oneLine(finding.text, 300),
          listed,
        },
      ];
    });
  });
  const refused = runs.flatMap((run) =>
    run.attempts.flatMap((attempt) => refusedFacts(attempt, primary)),
  );
  return [...offList, ...refused];
}

/**
 * The functional area list's drift facts (15-functional-domain-gates, "Drift"), for
 * `run.coverage@2`: per revision, each id it added (`fa_added`) and dropped (`fa_dropped`), with the
 * stage or person that revised it in `activityType`; then each functional area a developer's change
 * landed in (`touchedAreas`) that the last list does not name (`fa_off_list`) — which stage missed
 * functional areas. Nothing for a CR without a list.
 */
export function functionalAreaListFactsOf(view: RecordView): CoverageFact[] {
  const revisions = view.functionalAreaList ?? [];
  const last = revisions.at(-1);
  if (last === undefined) return [];
  const changeFacts = revisions.flatMap((revision) => {
    const number = String(numberOf(revision['revision']));
    const by = typeof revision['revisedBy'] === 'string' ? revision['revisedBy'] : null;
    const changes = asRow(revision['changes']);
    return (['added', 'dropped'] as const).flatMap((what) =>
      idsOf(what === 'added' ? changes?.['added'] : changes?.['dropped']).map(
        (id): CoverageFact => ({
          ...BLANK,
          kind: what === 'added' ? 'fa_added' : 'fa_dropped',
          key: `${number}:${id}`,
          activityType: by,
          area: id,
          detail: what === 'dropped' ? droppedReasonOf(revision, id) : null,
        }),
      ),
    );
  });
  const listed = new Set(
    (Array.isArray(last['entries']) ? last['entries'] : [])
      .map((entry: unknown) => asRow(entry)?.['functionalAreaId'])
      .filter((id): id is string => typeof id === 'string'),
  );
  const missed = new Set<string>();
  for (const run of foldedRuns(view)) {
    if (run.activityType !== 'developer' || !allowed(run.last)) continue;
    for (const area of touchedAreasOf(run.last)) if (!listed.has(area)) missed.add(area);
  }
  return [
    ...changeFacts,
    ...[...missed].map(
      (area): CoverageFact => ({
        ...BLANK,
        kind: 'fa_off_list',
        key: area,
        activityType: 'developer',
        area,
        detail: 'the change landed here; the last functional area list does not name it',
      }),
    ),
  ];
}

function asRow(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function idsOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}

function numberOf(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

function droppedReasonOf(revision: Record<string, unknown>, id: string): string | null {
  const dropped = Array.isArray(revision['dropped']) ? revision['dropped'] : [];
  const entry = dropped.map((d: unknown) => asRow(d)).find((d) => d?.['functionalAreaId'] === id);
  return typeof entry?.['reason'] === 'string' ? entry['reason'] : null;
}

export function coverageOf(view: RecordView): CoverageFact[] {
  const runs = foldedRuns(view);
  const { given, scopesKnown } = givenOf(runs);
  return [
    ...areaFacts(view, runs, given, scopesKnown),
    ...pathFacts(runs, given, scopesKnown),
    ...findingFacts(view, runs),
  ];
}
