// The change request's functional area list judged against what the change wrote
// (_plans/mvp-rework/15-functional-domain-gates.md, "Phase commit" and "Before the PR").
//
// PURE and sync, like the scope verdict beside it (`containment.ts`): the phase commit hands it the
// list, the map compiled from the worktree after the commit, the map at the merge base, the whole
// CR's changed paths and the lint findings on both sides, and records what it returns.
//
//   phase      what this phase owed the map: every functional area its plan entry creates is in
//              the compiled map (`planned_functional_area_missing`), the map lints no worse than at
//              the merge base (`map_lint_new_findings`), and no folder's floor went down
//              (`map_amend_lowers_floor`). Any of these fails the commit.
//   beforePr   what the whole change owes before the PR, judged at the merge gate: every changed
//              code file lands in a functional area the list covers (`functional_area_off_list`),
//              every new or amended functional area is in the map (`new_functional_area_not_created`),
//              every entry is landed in or says why not (`functional_area_listed_unused`), and the
//              map lints no worse (`map_lint_new_findings`).
//
// Code files only: Rogo's own records (`_rogo/` at any depth, the root `_adf/`), lockfiles and
// build output (`isUninteresting`, which asks `isRogoRecord`) are not code. For `listedUnused`
// alone, a changed `_rogo/policy.yaml` counts toward its own folder's default areas (the base entry
// when deleted), never its per-file areas. A file a central map's root policy governs by default
// counts as the root policy's area, not as off the list.

import type {
  CompiledAreaIndex,
  CrFunctionalAreaEntry,
  FunctionalAreaCheck,
  FunctionalAreaCheckFinding,
  Rigor,
  Sensitivity,
} from '@rogo/api-schemas';
import { RIGOR_ORDER, SENSITIVITY_ORDER } from '@rogo/api-schemas';
import { isUnder, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { areasOf, definitionsOf, meetingIds } from './hierarchy.js';
import { isUninteresting, resolveLabels } from './labels.js';
import { codeMapFindings } from './lint.js';
import type { ToolingFinding } from './tooling-exclusion.js';

const UNMAPPED = 'unmapped';

export interface MapLint {
  errors: string[];
  warnings: string[];
}

/** The map's lint as the gate judges it: the compile's and lint's errors plus the tooling's. */
export function mapLintOf(
  index: CompiledAreaIndex,
  allPaths: readonly string[],
  tooling: readonly ToolingFinding[],
): MapLint {
  if (index.format === 'none') return { errors: [], warnings: [] };
  const findings = codeMapFindings(index, allPaths, []);
  return {
    errors: [...findings.errors, ...tooling.map((finding) => finding.message)],
    warnings: findings.warnings,
  };
}

export interface FunctionalAreaCheckInput {
  list: readonly CrFunctionalAreaEntry[];
  index: CompiledAreaIndex;
  baseIndex: CompiledAreaIndex;
  // The whole CR's changed paths against its target branch.
  changed: readonly string[];
  // What this phase's plan entry creates.
  phaseCreates: readonly string[];
  lint: { worktree: MapLint; base: MapLint };
}

export function checkFunctionalAreas(input: FunctionalAreaCheckInput): FunctionalAreaCheck {
  const lint = newLintFindings(input.lint);
  const phase = [
    plannedMissing(input),
    lint.finding,
    loweredFloors(input.index, input.baseIndex),
  ].filter((finding): finding is FunctionalAreaCheckFinding => finding !== null);
  const beforePr = [offList(input), notCreated(input), listedUnused(input), lint.finding].filter(
    (finding): finding is FunctionalAreaCheckFinding => finding !== null,
  );
  return { phase, beforePr, lintWarnings: lint.warnings };
}

// ── the shared reach rule ──────────────────────────────────────────────────

/**
 * Each changed code file whose functional areas meet no entry of the list (the same, above or
 * under), as `path → areas`. A file under a new entry's folder counts as that entry; a file with no
 * functional area at all meets only an `unmapped` entry. Shared with the developer gate's
 * `functional_area_reach_unlisted`, which asks it of the declared changes before the commit.
 */
export function offListPaths(
  index: CompiledAreaIndex,
  list: readonly CrFunctionalAreaEntry[],
  paths: readonly string[],
): string[] {
  const listedIds = list.map((entry) => entry.functionalAreaId);
  const meeting = new Set(meetingIds(index, listedIds));
  const newDirs = newEntryDirs(list);
  const unmappedListed = listedIds.includes(UNMAPPED);
  return codePaths(paths)
    .filter((filePath) => !newDirs.some((dir) => isUnder(filePath, dir.dir)))
    .flatMap((filePath) => {
      const areas = resolveLabels(index, filePath).areas;
      if (areas.length === 0) return unmappedListed ? [] : [`${filePath} → ${UNMAPPED}`];
      return areas.some((id) => meeting.has(id)) ? [] : [`${filePath} → ${areas.join(', ')}`];
    });
}

// ── phase ──────────────────────────────────────────────────────────────────

function plannedMissing(input: FunctionalAreaCheckInput): FunctionalAreaCheckFinding | null {
  const items = input.phaseCreates.flatMap((id) => {
    const entry = input.list.find((e) => e.functionalAreaId === id);
    if (entry === undefined || entry.status === 'existing') return [];
    const why = missingFromMap(entry, input.index);
    return why === null ? [] : [`${id}: ${why}`];
  });
  return items.length === 0
    ? null
    : {
        rule: 'planned_functional_area_missing',
        message: `This phase was to create ${items.length === 1 ? 'a functional area' : 'functional areas'} the map compiled from the worktree does not have: ${items.join('; ')}. The coder writes each with write_functional_area in this phase.`,
        items,
      };
}

function newLintFindings(lint: FunctionalAreaCheckInput['lint']): {
  finding: FunctionalAreaCheckFinding | null;
  warnings: string[];
} {
  const baseErrors = new Set(lint.base.errors);
  const baseWarnings = new Set(lint.base.warnings);
  const items = lint.worktree.errors.filter((error) => !baseErrors.has(error));
  const warnings = lint.worktree.warnings.filter((warning) => !baseWarnings.has(warning));
  return {
    warnings,
    finding:
      items.length === 0
        ? null
        : {
            rule: 'map_lint_new_findings',
            message: `The code map lints worse than at the merge base: ${items.join('; ')}.`,
            items,
          },
  };
}

function loweredFloors(
  index: CompiledAreaIndex,
  baseIndex: CompiledAreaIndex,
): FunctionalAreaCheckFinding | null {
  const before = new Map(baseIndex.areas.map((entry) => [entry.dir, entry]));
  const items = index.areas.flatMap((entry) => {
    const base = before.get(entry.dir);
    if (base === undefined) return [];
    const where = entry.dir === '' ? 'the repository root' : entry.dir;
    return [
      ...(rigorLower(base.rigor, entry.rigor)
        ? [`${where}: rigor ${String(base.rigor)} → ${String(entry.rigor)}`]
        : []),
      ...(sensitivityLower(base.sensitivity, entry.sensitivity)
        ? [`${where}: sensitivity ${base.sensitivity} → ${entry.sensitivity}`]
        : []),
    ];
  });
  return items.length === 0
    ? null
    : {
        rule: 'map_amend_lowers_floor',
        message: `A floor went down in the written map: ${items.join('; ')}. rigor and sensitivity may only get stricter.`,
        items,
      };
}

function rigorLower(before: Rigor | null, after: Rigor | null): boolean {
  if (before === null) return false;
  return after === null || RIGOR_ORDER.indexOf(after) < RIGOR_ORDER.indexOf(before);
}

function sensitivityLower(before: Sensitivity, after: Sensitivity): boolean {
  return SENSITIVITY_ORDER.indexOf(after) < SENSITIVITY_ORDER.indexOf(before);
}

// ── before the PR ──────────────────────────────────────────────────────────

function offList(input: FunctionalAreaCheckInput): FunctionalAreaCheckFinding | null {
  if (input.index.format === 'none') return null;
  const items = offListPaths(input.index, input.list, input.changed);
  return items.length === 0
    ? null
    : {
        rule: 'functional_area_off_list',
        message: `Changed code lands in functional areas the change request's list does not cover: ${items.join('; ')}.`,
        items,
      };
}

function notCreated(input: FunctionalAreaCheckInput): FunctionalAreaCheckFinding | null {
  const items = input.list.flatMap((entry) => {
    if (entry.status === 'existing') return [];
    const why = missingFromMap(entry, input.index);
    return why === null ? [] : [`${entry.functionalAreaId}: ${why}`];
  });
  return items.length === 0
    ? null
    : {
        rule: 'new_functional_area_not_created',
        message: `New or amended functional areas on the list are not in the code map: ${items.join('; ')}.`,
        items,
      };
}

// Padding: an entry no changed code file or own folder policy lands in, without `unusedReason`.
function listedUnused(input: FunctionalAreaCheckInput): FunctionalAreaCheckFinding | null {
  const items = listedUnusedIds(input);
  return items.length === 0
    ? null
    : {
        rule: 'functional_area_listed_unused',
        message: `No changed code file or folder policy lands in ${items.join(', ')}, and the list gives no reason for keeping ${items.length === 1 ? 'it' : 'them'}.`,
        items,
      };
}

/**
 * The list's entries no changed code file or own folder policy lands in and that give no
 * `unusedReason`, in the list's order; none on a repository with no map. The one rule
 * `functional_area_listed_unused` judges by — here before the PR, and on the developer gate of a
 * final fix (functional-area-unused-entry-fixable 3.2), on the tree as submitted.
 */
export function listedUnusedIds(
  input: Pick<FunctionalAreaCheckInput, 'list' | 'index' | 'baseIndex' | 'changed'>,
): string[] {
  if (input.index.format === 'none') return [];
  const landed = new Set<string>();
  const newDirs = newEntryDirs(input.list);
  for (const filePath of codePaths(input.changed)) {
    const inNew = newDirs.filter((dir) => isUnder(filePath, dir.dir)).map((dir) => dir.id);
    const areas = resolveLabels(input.index, filePath).areas;
    for (const id of [...inNew, ...(areas.length === 0 ? [UNMAPPED] : areas)]) landed.add(id);
  }
  for (const id of changedPolicyAreas(input)) landed.add(id);
  return input.list
    .filter((entry) => entry.unusedReason === undefined && !landed.has(entry.functionalAreaId))
    .map((entry) => entry.functionalAreaId);
}

// Policy edits are relevant only to listedUnused: all other checks keep codePaths.
function changedPolicyAreas(
  input: Pick<FunctionalAreaCheckInput, 'index' | 'baseIndex' | 'changed'>,
): string[] {
  const landed: string[] = [];
  for (const filePath of input.changed) {
    const dir = policyFolder(normalizeRepoPath(filePath) ?? filePath);
    if (dir === null) continue;
    // Resolve the policy's OWN folder, not a file path: resolveLabels(dir)
    // would choose the parent. Fall back only when that exact entry disappeared.
    const entry =
      input.index.areas.find((area) => area.dir === dir) ??
      input.baseIndex.areas.find((area) => area.dir === dir);
    if (entry !== undefined) landed.push(...areasOf(entry));
  }
  return landed;
}

function policyFolder(filePath: string): string | null {
  if (filePath === '_rogo/policy.yaml') return '';
  const suffix = '/_rogo/policy.yaml';
  return filePath.endsWith(suffix) ? filePath.slice(0, -suffix.length) : null;
}

// ── helpers ────────────────────────────────────────────────────────────────

// Why a new or amended entry is not (yet) in the compiled map; null when it is.
function missingFromMap(entry: CrFunctionalAreaEntry, index: CompiledAreaIndex): string | null {
  const definition = definitionsOf(index).find((d) => d.id === entry.functionalAreaId);
  if (entry.status === 'new') return definition === undefined ? 'not defined' : null;
  if (entry.status !== 'amend') return null;
  if (definition === undefined) return 'not defined';
  const { name, purpose, parent, crossCutting } = entry.changes;
  const stale = [
    name !== undefined && definition.name !== name ? 'name' : null,
    purpose !== undefined && definition.purpose !== purpose ? 'purpose' : null,
    parent !== undefined && definition.parent !== parent ? 'parent' : null,
    crossCutting !== undefined && definition.crossCutting !== crossCutting ? 'crossCutting' : null,
  ].filter((field): field is string => field !== null);
  return stale.length === 0 ? null : `amendment not applied (${stale.join(', ')})`;
}

// A new entry's folder as declared: `isUnder` reads it as a repo path.
function newEntryDirs(list: readonly CrFunctionalAreaEntry[]): { id: string; dir: string }[] {
  return list.flatMap((entry) =>
    entry.status === 'new' && entry.dir !== undefined
      ? [{ id: entry.functionalAreaId, dir: entry.dir }]
      : [],
  );
}

// The changed code files as repo paths, each once; one that is not a repo path is kept as written.
function codePaths(paths: readonly string[]): string[] {
  return [...new Set(paths.map((filePath) => normalizeRepoPath(filePath) ?? filePath))].filter(
    (filePath) => !isUninteresting(filePath),
  );
}
