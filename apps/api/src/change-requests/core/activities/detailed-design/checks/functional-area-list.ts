// `detailed-design.functional-area-list` — the detailed design keeps the CR functional area list
// (design-levels-adoption 1.3: moved behind the check registry from the detailed design's gate,
// rule 9, unchanged; 15-functional-domain-gates). Only on a CR the list gates, and only when the
// detail carries one: every line lands in an entry, every entry has a planned code file landing in
// it — by the merge gate's own rule (`functional-area-check.ts`: code, never Rogo's records or a
// non-file artifact; a `_rogo/policy.yaml` toward the areas it declares) — or says why not, a
// new functional area is placed in a folder with its map files on `files`, a new file is never
// `unmapped` on a mapped repository, the detail adds no new or amended functional area the
// high-level design did not list, and nothing on the incoming list is left behind unsaid.
//
// The findings are the detailed design's gate's, rendered there; the check only says what it
// found. Pure.

import type { CompiledAreaIndex, CrFunctionalAreaEntry } from '@rogo/api-schemas';
import { isRogoRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import {
  declaredAreas,
  isUninteresting,
  knownAreaIds,
} from '../../../../../governance/core/code-map-driven-governance/labels.js';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import { listMapFiles } from '../../../domain/functional-area-list.js';
import {
  droppedSilently,
  type IncomingFunctionalAreaList,
} from '../../solution-design/checks/area-placement.js';
import { linesOf } from '../lines.js';
import type { SubmitDetailedDesignInput } from '../schema.js';
import { UNMAPPED_AREA } from '../schema.js';

export type FunctionalAreaListDelivery = Pick<
  SubmitDetailedDesignInput,
  'files' | 'otherArtifacts' | 'functionalAreas' | 'droppedFunctionalAreas'
>;

export interface FunctionalAreaListContext {
  areaIndex: CompiledAreaIndex;
  // The approved high-level design's functional area list; null: no high-level design on record.
  highLevel: { functionalAreas?: CrFunctionalAreaEntry[] | undefined } | null;
  incomingList?: IncomingFunctionalAreaList | null | undefined;
}

export type FunctionalAreaListFinding =
  | { rule: 'file_functional_area_unlisted'; entries: string[] }
  | { rule: 'functional_area_listed_uncovered'; ids: string[] }
  | { rule: 'new_functional_area_unplaced'; ids: string[] }
  | { rule: 'new_file_unmapped'; paths: string[] }
  | { rule: 'new_functional_area_map_files_missing'; entries: string[] }
  | { rule: 'functional_area_added_late'; ids: string[] }
  | { rule: 'functional_area_dropped_silently'; ids: string[] };

type ListRule = (
  payload: FunctionalAreaListDelivery,
  ctx: FunctionalAreaListContext,
) => FunctionalAreaListFinding | null;

// ── 9. the CR functional area list (15-functional-domain-gates) ─────────────
// Only on a CR the list gates, and only when the detail carries one: every line lands in an
// entry, every entry has a planned code file (or says why not), a new functional area is placed in
// a folder with its map files on `files`, a new file is never `unmapped` on a mapped repository, and the
// detail adds no new or amended functional area the high-level design did not list.
function gatedList(
  payload: FunctionalAreaListDelivery,
  ctx: FunctionalAreaListContext,
): CrFunctionalAreaEntry[] | null {
  if (ctx.incomingList?.gated !== true) return null;
  return payload.functionalAreas ?? [];
}

const fileListedRule: ListRule = (payload, ctx) => {
  const list = gatedList(payload, ctx);
  if (list === null) return null;
  const listed = new Set(list.map((entry) => entry.functionalAreaId));
  const entries = linesOf(payload).flatMap((line) => {
    const off = (line.areas ?? []).filter((id) => !listed.has(id));
    return off.length === 0 ? [] : [`${line.label} → ${off.join(', ')}`];
  });
  return entries.length === 0 ? null : { rule: 'file_functional_area_unlisted', entries };
};

// Padding: an entry no planned code file names directly — a parent named only through its
// children counts as unused — refuses unless it says why. "Used" is the merge gate's rule
// (`functional-area-check.ts`, `codePaths` + `changedPolicyAreas`): a `files` line counts only when
// its path is code (not `isUninteresting`, which takes in Rogo's own records — `_rogo/decisions/*`,
// the central list `_rogo/functional-area-list.yaml`), or when it is a `_rogo/policy.yaml`, toward
// the areas it declares. `otherArtifacts` (a migration, a setting, an env variable) never count, so
// an entry backed only by one — or an amendment that only edits the central list — needs an
// `unusedReason`. An existing entry is judged only where the repository has a map (with none, no
// line names an area).
const listedCoveredRule: ListRule = (payload, ctx) => {
  const list = gatedList(payload, ctx);
  if (list === null) return null;
  const hasMap = knownAreaIds(ctx.areaIndex) !== undefined;
  const named = new Set(
    payload.files
      .filter((file) => landsCode(normalizeRepoPath(file.path) ?? file.path))
      .flatMap((file) => file.areas ?? []),
  );
  const ids = list
    .filter((entry) => entry.unusedReason === undefined)
    .filter((entry) => entry.status !== 'existing' || hasMap)
    .map((entry) => entry.functionalAreaId)
    .filter((id) => !named.has(id));
  return ids.length === 0 ? null : { rule: 'functional_area_listed_uncovered', ids };
};

// A planned file the merge gate counts toward an area: code, or a folder's (or the root's) policy.
function landsCode(filePath: string): boolean {
  return isPolicyFile(filePath) || !isUninteresting(filePath);
}

function isPolicyFile(filePath: string): boolean {
  return filePath === '_rogo/policy.yaml' || filePath.endsWith('/_rogo/policy.yaml');
}

const newPlacedRule: ListRule = (payload, ctx) => {
  const list = gatedList(payload, ctx);
  if (list === null) return null;
  const ids = list
    .filter((entry) => entry.status === 'new' && entry.dir === undefined)
    .map((entry) => entry.functionalAreaId);
  return ids.length === 0 ? null : { rule: 'new_functional_area_unplaced', ids };
};

const newFileMappedRule: ListRule = (payload, ctx) => {
  if (gatedList(payload, ctx) === null || knownAreaIds(ctx.areaIndex) === undefined) return null;
  const paths = payload.files
    .filter((file) => file.status === 'new' && (file.areas ?? []).includes(UNMAPPED_AREA))
    .map((file) => file.path)
    // Rogo's own records — its documents and the map's files — are never code.
    .filter((path) => !isRogoRecord(path));
  return paths.length === 0 ? null : { rule: 'new_file_unmapped', paths };
};

const mapFilesListedRule: ListRule = (payload, ctx) => {
  const list = gatedList(payload, ctx);
  if (list === null) return null;
  const onFiles = new Set(payload.files.map((file) => normalizeRepoPath(file.path) ?? file.path));
  const format = ctx.areaIndex.format;
  const defining = new Map(declaredAreas(ctx.areaIndex).map((a) => [a.area, a.sourceFile]));
  const entries = list.flatMap((entry) => {
    const missing = listMapFiles(entry, format, defining.get(entry.functionalAreaId)).filter(
      (path) => !onFiles.has(path),
    );
    return missing.length === 0 ? [] : [`${entry.functionalAreaId}: ${missing.join(', ')}`];
  });
  return entries.length === 0 ? null : { rule: 'new_functional_area_map_files_missing', entries };
};

const addedLateRule: ListRule = (payload, ctx) => {
  const list = gatedList(payload, ctx);
  const highLevel = ctx.highLevel?.functionalAreas;
  if (list === null || highLevel === undefined) return null;
  const created = new Set(
    highLevel.filter((entry) => entry.status !== 'existing').map((e) => e.functionalAreaId),
  );
  const ids = list
    .filter((entry) => entry.status !== 'existing' && !created.has(entry.functionalAreaId))
    .map((entry) => entry.functionalAreaId);
  return ids.length === 0 ? null : { rule: 'functional_area_added_late', ids };
};

const droppedSilentlyRule: ListRule = (payload, ctx) => {
  const list = gatedList(payload, ctx);
  const incoming = ctx.incomingList;
  if (list === null || incoming === undefined || incoming === null) return null;
  const ids = droppedSilently(incoming.entries, list, payload.droppedFunctionalAreas);
  return ids.length === 0 ? null : { rule: 'functional_area_dropped_silently', ids };
};

const RULES: readonly ListRule[] = [
  fileListedRule,
  listedCoveredRule,
  newPlacedRule,
  newFileMappedRule,
  mapFilesListedRule,
  addedLateRule,
  droppedSilentlyRule,
];

export const detailedDesignFunctionalAreaListCheck: Check<
  FunctionalAreaListDelivery,
  FunctionalAreaListContext,
  FunctionalAreaListFinding
> = {
  id: 'detailed-design.functional-area-list',
  describe:
    'on a CR the functional area list gates: every line is on the list, every entry is used or says why, new ones are placed with their map files, and nothing is dropped unsaid',
  mode: 'blocking',
  run: (delivery, context) => resultOf(delivery, context),
};

function resultOf(
  delivery: FunctionalAreaListDelivery,
  context: FunctionalAreaListContext,
): CheckResult<FunctionalAreaListFinding> {
  const findings = RULES.map((rule) => rule(delivery, context)).filter(
    (finding): finding is FunctionalAreaListFinding => finding !== null,
  );
  const flagged = new Map<string, string[]>();
  for (const finding of findings) flag(flagged, idsNamedBy(finding), finding.rule);
  const list = delivery.functionalAreas ?? [];
  return {
    checkId: detailedDesignFunctionalAreaListCheck.id,
    findings,
    items: itemsOf(
      'part',
      list.map((entry) => entry.functionalAreaId),
      flagged,
    ),
  };
}

// The list entries a finding names; a finding about a file or a map file names none.
function idsNamedBy(finding: FunctionalAreaListFinding): readonly string[] {
  switch (finding.rule) {
    case 'functional_area_listed_uncovered':
    case 'new_functional_area_unplaced':
    case 'functional_area_added_late':
    case 'functional_area_dropped_silently': {
      return finding.ids;
    }
    case 'new_functional_area_map_files_missing': {
      return finding.entries.map((entry) => entry.split(':')[0] ?? entry);
    }
    default: {
      return [];
    }
  }
}
