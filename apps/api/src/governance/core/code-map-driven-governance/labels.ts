// The code map's consumer API.
//
// Every consumer — read scope, the scope verdict at commit, the evidence the
// reviewer sees — asks one of three questions, and they all ask it here so
// they all get the same answer:
//
//   resolveLabels    what is true of THIS file?
//   filesForAreas    which files do THESE areas cover?
//   unclaimedFiles   which files does NO area cover?
//
// A policy file governs its own folder and everything under it, so all three
// reduce to a longest-prefix match on the directory. There is no pattern
// language, nothing to compile, and nothing a target repo can write that
// takes more than linear time to answer. Two refinements, by the policy's own
// choice:
//   - `files:` names a file, or a subfolder, under the policy's folder and
//     gives it its own functional areas. The most specific entry wins over
//     the folder default; a deeper policy file wins over every entry. The
//     labels stay the folder's.
//   - a `coversSubfolders: false` policy gives its default functional areas
//     to the files directly in its folder only (its labels still reach
//     everything under it; its `files:` entries still apply).
//
// Beside them, the map-wide questions: which functional areas it declares
// (`declaredAreas`, `knownAreaIds`), whether there is a map at all
// (`hasCodeMap`), and whether it can be trusted (`isInvalid`). The tree
// itself — ancestors, descendants, coverage, former ids — is hierarchy.ts.
//
// PURE AND SYNC, by construction. They take an already-compiled index and a
// path list and never touch the filesystem — which is what lets them run
// inside a Temporal activity handler with no new workflow call, and what
// makes them unit-testable with no fixture repo at all.

import type { CompiledArea, CompiledAreaIndex, ResolvedLabels } from '@rogo/api-schemas';
import { dirOf, isRogoRecord, isUnder, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import {
  ancestorsOf,
  areasOf,
  coverageIdsOf,
  definitionsOf,
  fileEntriesOf,
  resolveIds,
} from './hierarchy.js';

// Files no area is ever expected to claim. Without these the unclaimed report
// opens on lockfiles and vendored output, and nobody reads it a second time.
// Rogo's own records (`isRogoRecord`: a `_rogo` folder at any depth — documents,
// change-request records, the map's own files — and the root `_adf`) are never
// claimed either: the compiler never descends into them, and they are never a
// capability.
const UNINTERESTING_DIRS = new Set(['node_modules', 'dist', 'build', '.next', 'coverage', '.git']);
const UNINTERESTING_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']);

/**
 * Everything the code map knows about one repo-root-relative file path.
 *
 * The deepest policy folder containing the file wins — it is the most
 * specific statement about that code, and the compiler has already folded
 * every ancestor's value into it.
 */
export function resolveLabels(index: CompiledAreaIndex, filePath: string): ResolvedLabels {
  const normalized = normalizeRepoPath(rootRelative(filePath));
  const entry = normalized === null ? null : governingPolicy(index, normalized);
  if (normalized === null || entry === null) {
    // No policy file anywhere above this path. Nothing is declared, so
    // nothing is claimed — and the floors sit at their own bottom.
    return {
      areas: [],
      area: null,
      sensitivity: 'normal',
      rigor: null,
      maturity: null,
      contractSurface: false,
      risk: null,
      unclaimed: true,
    };
  }
  const claim = claimedBy(entry, normalized);
  const areas = [...claim.areas];
  return {
    areas,
    area: areas[0] ?? null,
    sensitivity: entry.sensitivity,
    rigor: entry.rigor,
    maturity: entry.maturity,
    contractSurface: entry.contractSurface,
    risk: entry.risk,
    // A file no area covers is UNCLAIMED — a finding of its own, never "it
    // belongs to whatever is above it".
    unclaimed: isUnclaimed(index, entry, claim),
  };
}

// One declared functional area, in the shape every reader of the old
// one-folder-per-area entries already reads, plus every folder naming it and
// every `files:` entry path naming it.
export type DeclaredArea = CompiledArea & { area: string; dirs: string[]; files: string[] };

/**
 * One entry per DECLARED functional area — what the picker, the intake
 * analyst and the triage gate want, as opposed to `index.areas`, which is one
 * entry per policy FOLDER.
 *
 * Old format: the folder that defines each area, shallowest first, exactly
 * as before, plus `dirs`. Central format: one per definition in the list's
 * order, folderless ones included. There `dir` is `dirs[0]`, or '' for a
 * functional area with no folder of its own — '' here does NOT mean the
 * repository root (readers move to `dirs`) — and the labels are its first
 * folder's, or for a folderless one its nearest ancestor's with a folder.
 * For labels over everything a functional area covers, `coveredLabels`.
 */
export function declaredAreas(index: CompiledAreaIndex): DeclaredArea[] {
  if (index.format === 'central' || index.format === 'unreadable') {
    return centralDeclaredAreas(index);
  }
  const dirsOf = new Map(
    definitionsOf(index).map((definition) => [definition.id, definition.dirs]),
  );
  const seen = new Set<string>();
  const out: DeclaredArea[] = [];
  for (const entry of index.areas) {
    if (entry.area === null || seen.has(entry.area)) continue;
    seen.add(entry.area);
    out.push({
      ...entry,
      area: entry.area,
      dirs: [...(dirsOf.get(entry.area) ?? [entry.dir])],
      files: [],
    });
  }
  return out;
}

const NO_LABELS = {
  sensitivity: 'normal',
  rigor: null,
  maturity: null,
  contractSurface: false,
  risk: null,
} as const satisfies Partial<CompiledArea>;

function centralDeclaredAreas(index: CompiledAreaIndex): DeclaredArea[] {
  const entryAt = new Map(index.areas.map((entry) => [entry.dir, entry]));
  const definitions = definitionsOf(index);
  const byId = new Map(definitions.map((definition) => [definition.id, definition]));
  // The folder whose labels stand for a definition: its first own folder,
  // else the policy holding its first `files:` entry, else its nearest
  // ancestor's.
  const labelFolder = (id: string): CompiledArea | null => {
    for (const candidate of [id, ...ancestorsOf(index, id)]) {
      const definition = byId.get(candidate);
      const dir = definition?.dirs[0];
      const entry = dir === undefined ? undefined : entryAt.get(dir);
      if (entry !== undefined) return entry;
      const file = definition?.files?.[0];
      const holder = file === undefined ? null : governingPolicy(index, file);
      if (holder !== null) return holder;
    }
    return null;
  };
  return definitions.map((definition) => {
    const folder = labelFolder(definition.id);
    return {
      dir: definition.dirs[0] ?? '',
      dirs: [...definition.dirs],
      files: [...(definition.files ?? [])],
      areas: [definition.id],
      area: definition.id,
      coversSubfolders: folder?.coversSubfolders ?? true,
      name: definition.name,
      purpose: definition.purpose,
      features: [...definition.features],
      sensitivity: folder?.sensitivity ?? NO_LABELS.sensitivity,
      rigor: folder?.rigor ?? NO_LABELS.rigor,
      maturity: folder?.maturity ?? NO_LABELS.maturity,
      contractSurface: folder?.contractSurface ?? NO_LABELS.contractSurface,
      risk: folder?.risk ?? NO_LABELS.risk,
      parent: definition.parent,
      crossCutting: definition.crossCutting,
      depth: definition.depth,
      sourceFile: definition.sourceFile,
    };
  });
}

/**
 * The declared area ids a gate may check a payload's ids against, or
 * `undefined` when the repository has NO map at all — the tri-state every
 * area rule reads: "no map, skip the check" (the intake gate's precedent).
 *
 * Only `format: 'none'` is that permissive state. A map with policy files
 * that declare nothing, a central list that does not parse, a branch that
 * could not be read: each is a map in which a named id does not exist (the
 * last two know no id at all). Former ids are listed too: an old id is still
 * a known one, and its readers resolve it (`resolveIds`).
 */
export function knownAreaIds(index: CompiledAreaIndex): string[] | undefined {
  if (index.format === 'none') return undefined;
  if (index.format === 'unreadable') return [];
  const definitions = definitionsOf(index);
  const ids = new Set(definitions.map((definition) => definition.id));
  for (const definition of definitions) {
    for (const former of definition.formerly) ids.add(former);
  }
  return [...ids];
}

/** Whether the repository has a code map at all — a central list, or at
 *  least one folder policy. A map that is broken or unreadable is one. */
export function hasCodeMap(index: CompiledAreaIndex): boolean {
  return index.format !== 'none';
}

/**
 * Whether the map cannot be trusted as a hierarchy: the branch could not be
 * read, or the central list is broken (it does not parse, an id is listed
 * twice, a parent is unknown or in a cycle, a folder names an id the list
 * does not define or carries a definition). Work must not start on its own
 * against an invalid map. A loosened floor does not make a map invalid: the
 * compiler kept the stricter floor, so what it produced is safe to act on —
 * which is why those errors are not in `hierarchyErrors`.
 */
export function isInvalid(index: CompiledAreaIndex): boolean {
  return index.format === 'unreadable' || index.hierarchyErrors.length > 0;
}

/**
 * Every path belonging to any of the named functional areas — to one of them
 * or to anything under one: a parent covers its descendants, and a
 * folderless one covers its nearest ancestor's files (`coverageIdsOf`).
 * Former ids resolve first. Unknown ids contribute nothing — a stale id must
 * not silently widen a scope to the repo.
 */
export function filesForAreas(
  index: CompiledAreaIndex,
  areaIds: readonly string[],
  allPaths: readonly string[],
): string[] {
  const wanted = new Set(resolveIds(index, areaIds).flatMap((id) => coverageIdsOf(index, id)));
  if (wanted.size === 0) return [];
  return allPaths
    .flatMap((filePath) => normalizeRepoPath(rootRelative(filePath)) ?? [])
    .filter((filePath) => {
      const entry = governingPolicy(index, filePath);
      return entry !== null && claimedBy(entry, filePath).areas.some((id) => wanted.has(id));
    });
}

/** Files no area claims, minus the never-interesting set. */
export function unclaimedFiles(index: CompiledAreaIndex, allPaths: readonly string[]): string[] {
  const unclaimed: string[] = [];
  for (const raw of allPaths) {
    const filePath = normalizeRepoPath(rootRelative(raw));
    if (filePath === null || isUninteresting(filePath)) continue;
    const entry = governingPolicy(index, filePath);
    if (entry !== null && !isUnclaimed(index, entry, claimedBy(entry, filePath))) continue;
    unclaimed.push(filePath);
  }
  return unclaimed;
}

/** What the governing policy gives one file: the functional areas, and the
 *  `files:` entry path they come from (null = the folder default). */
export interface FileClaim {
  areas: readonly string[];
  fileEntry: string | null;
}

/**
 * The functional areas the governing entry gives this (normalized,
 * repo-root-relative) file: the most specific `files:` entry matching it —
 * the file itself, or a subfolder it sits under — else the folder default,
 * all of it unless the policy keeps it to its own folder and the file sits
 * deeper.
 */
export function claimedBy(entry: CompiledArea, filePath: string): FileClaim {
  let best: { path: string; areas: string[] } | null = null;
  for (const file of fileEntriesOf(entry)) {
    if (!isUnder(filePath, file.path)) continue;
    if (best === null || file.path.length > best.path.length) best = file;
  }
  if (best !== null) return { areas: best.areas, fileEntry: best.path };
  if (entry.coversSubfolders || dirOf(filePath) === entry.dir) {
    return { areas: areasOf(entry), fileEntry: null };
  }
  return { areas: [], fileEntry: null };
}

// Old format: unclaimed = no functional area. Central format: also a file the
// root's own policy governs by its default — the root names `shared` for its
// defaults, and a source file nothing deeper maps is a finding, not shared
// code (plan decision 1.5). A file the root names in `files:` is mapped on
// purpose, so claimed.
function isUnclaimed(index: CompiledAreaIndex, entry: CompiledArea, claim: FileClaim): boolean {
  if (claim.areas.length === 0) return true;
  if (claim.fileEntry !== null) return false;
  return index.format === 'central' && entry.dir === '';
}

/**
 * The policy governing this (repo-root-relative) path: the deepest policy
 * folder that contains it. The repo root ('') contains everything. Its labels
 * are the file's; `claimedBy` says which functional areas it gives the file.
 */
export function governingPolicy(index: CompiledAreaIndex, filePath: string): CompiledArea | null {
  const normalized = normalizeRepoPath(rootRelative(filePath));
  if (normalized === null) return null;
  let best: CompiledArea | null = null;
  for (const entry of index.areas) {
    if (!governs(entry.dir, normalized)) continue;
    if (best === null || entry.dir.length > best.dir.length) best = entry;
  }
  return best;
}

// Whether the policy in folder `dir` governs the repo path `filePath`: the root governs everything,
// any other folder what lies below it (`isUnder`) — the folder's own path is its parent's to govern
// (`functional-area-check.ts` resolves a policy's own folder apart). The `startsWith` pretest only
// skips, cheaply, pairs `isUnder` refuses (both sides are repo paths): this runs per file per policy.
function governs(dir: string, filePath: string): boolean {
  if (dir === '') return true;
  return filePath !== dir && filePath.startsWith(dir) && isUnder(filePath, dir);
}

/**
 * One of Rogo's own records (`isRogoRecord`), a lockfile, or a path under a folder no area is
 * ever expected to claim.
 */
export function isUninteresting(filePath: string): boolean {
  if (isRogoRecord(filePath)) return true;
  const segments = filePath.split('/');
  const name = segments.at(-1) ?? '';
  if (UNINTERESTING_FILES.has(name)) return true;
  return segments.slice(0, -1).some((segment) => UNINTERESTING_DIRS.has(segment));
}

// Paths are read as repo paths (`normalizeRepoPath`): a caller holding a `./`-prefixed or
// backslashed path would otherwise fail every match and fail it SILENTLY, which is the wrong
// direction to fail in. The one step before it: a leading `/` names the repository root here, not
// the filesystem's, so `/src/x.ts` is `src/x.ts`.
function rootRelative(filePath: string): string {
  const slashed = filePath.replaceAll('\\', '/').trimStart();
  return slashed.startsWith('/') ? slashed.slice(1) : slashed;
}
