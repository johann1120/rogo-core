// Read scope: the set of files an activity is TOLD to read for a change
// request. It is not a token optimisation and it is not a boundary:
//
//   ADVISORY. Delivered as paths in the prompt. The agent may read outside
//   it and nothing stops it. Enforcing reads breaks understanding — you
//   cannot judge a change to an area without reading its callers — and buys
//   nothing, because the agent that needs a file will find it anyway.
//
// What it IS for: naming the file set in advance. An open-ended "here is a
// repo, do the thing" run is the shape that fails; the same work with the
// files named up front is the shape that succeeds.
//
// Pure and sync: it takes a compiled index and a path list, never the
// filesystem. Both the headless gatherer and the interactive session service
// call THIS, which is what makes them capable of agreeing.

import type { CompiledAreaIndex } from '@rogo/api-schemas';
import { isUnder } from '@rogo/api-schemas/primitives';

import type { CrAreas } from '../../../change-requests/core/domain/cr-areas.js';
import { POLICY_FILE, ROGO_DIR } from './area-map.js';
import { coveringFolders, resolveIds } from './hierarchy.js';
import { filesForAreas } from './labels.js';

// Build output an area sweeps up. Reading it costs context and teaches an
// agent nothing about the code.
const BUILD_OUTPUT_DIRS = new Set(['node_modules', 'dist', 'build', '.next', 'coverage', '.git']);
const BUILD_OUTPUT_FILES = new Set(['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']);
const BUILD_OUTPUT_SUFFIXES = ['.min.js', '.min.css', '.map', '.tsbuildinfo'];

export interface ReadScope {
  /** Repo-root-relative paths, sorted. Contents are never inlined. */
  files: string[];
  /** How many build-output files were dropped. For the report. */
  excluded: { generated: number };
  /**
   * `true` when the CR has no classification, so the scope is the whole repo
   * rather than an area's slice. NOT an error — read scope is advisory, and a
   * wide scope is the correct answer to "we do not know which area this is".
   */
  unscoped: boolean;
}

/**
 * The files a CR's activities should be pointed at.
 *
 * `areas === null` (a CR that never ran intake) yields the whole repo with
 * `unscoped: true`. That is deliberate: read scope is advisory, and the
 * alternative — an empty scope — would tell an agent to read nothing, which
 * is worse than telling it to read everything.
 *
 * Each named functional area brings its whole coverage (`filesForAreas`): a
 * parent its descendants' files, a folderless one its nearest ancestor's, a
 * former id the areas it became (functional-area-hierarchy 2.2, 2.4). Specs
 * and tests stay in: the read bound leaves them out of a functional area's
 * COST, never out of what the agent is shown — the developer writes tests
 * (decision 1.11).
 */
export function resolveReadScope(
  index: CompiledAreaIndex,
  areas: CrAreas | null,
  allPaths: readonly string[],
): ReadScope {
  const unscoped = areas === null;
  const candidates = unscoped
    ? [...allPaths]
    : filesForAreas(index, [areas.primary, ...areas.touched], allPaths);

  const files: string[] = [];
  let generatedCount = 0;
  for (const filePath of candidates) {
    if (isBuildOutput(filePath)) {
      generatedCount += 1;
      continue;
    }
    files.push(filePath);
  }

  return {
    files: files.toSorted((a, b) => a.localeCompare(b)),
    excluded: { generated: generatedCount },
    unscoped,
  };
}

/**
 * Read scope narrowed to files under a directory prefix.
 *
 * The two compose rather than compete: the scope says which part of the repo
 * this CR is about, the prefix says which part of THAT this activity wants.
 * An empty or `.` prefix means the whole scope. Under is `isUnder`, the one
 * answer the document selector gives too: a prefix naming one file keeps it.
 */
export function narrowToPrefix(scope: ReadScope, prefix: string): string[] {
  return scope.files.filter((filePath) => isUnder(filePath, prefix));
}

function isBuildOutput(filePath: string): boolean {
  const segments = filePath.split('/');
  const name = segments.at(-1) ?? '';
  if (BUILD_OUTPUT_FILES.has(name)) return true;
  if (BUILD_OUTPUT_SUFFIXES.some((suffix) => name.endsWith(suffix))) return true;
  return segments.slice(0, -1).some((segment) => BUILD_OUTPUT_DIRS.has(segment));
}

// ── `area_files` (model-step-tools 9.5) ─────────────────────────────────────

export interface AreaFilesQuery {
  // One functional area; absent, the change request's own (its primary and touched areas).
  readonly area?: string;
  // Only the files under this folder (`isUnder`); absent or `.`, all of them.
  readonly prefix?: string;
}

export interface AreaFolder {
  readonly dir: string;
  // The policy file that governs the folder, repo-relative.
  readonly policy: string;
  readonly areas: readonly string[];
}

export interface AreaFiles {
  // The areas listed: the one asked, else the change request's.
  readonly areas: readonly string[];
  // No area to list by (the change request has none yet): every file of the repository.
  readonly unscoped: boolean;
  // The folders those areas cover, each with its policy file, shallowest first.
  readonly folders: readonly AreaFolder[];
  // Their files, sorted, build output left out — the read scope, asked for instead of inlined.
  readonly files: readonly string[];
  readonly excluded: ReadScope['excluded'];
}

/**
 * The files an area covers with each folder's policy file — the read scope a step used to be
 * handed inline (`resolveReadScope`), now asked for by area and paged by the tool. Unknown areas
 * list nothing, and say so through an empty `folders`.
 */
export function areaFilesOf(
  index: CompiledAreaIndex,
  crAreas: CrAreas | null,
  allPaths: readonly string[],
  query: AreaFilesQuery,
): AreaFiles {
  const areas: CrAreas | null =
    query.area === undefined ? crAreas : { primary: query.area, touched: [] };
  const scope = resolveReadScope(index, areas, allPaths);
  const prefix = query.prefix ?? '.';
  const files = prefix === '' || prefix === '.' ? scope.files : narrowToPrefix(scope, prefix);
  const ids = areas === null ? [] : [areas.primary, ...areas.touched];
  const folders = new Map<string, AreaFolder>();
  for (const id of resolveIds(index, ids)) {
    for (const entry of coveringFolders(index, id)) {
      if (folders.has(entry.dir)) continue;
      folders.set(entry.dir, {
        dir: entry.dir === '' ? '.' : entry.dir,
        policy:
          entry.dir === ''
            ? `${ROGO_DIR}/${POLICY_FILE}`
            : `${entry.dir}/${ROGO_DIR}/${POLICY_FILE}`,
        areas: entry.areas,
      });
    }
  }
  return {
    areas: ids,
    unscoped: scope.unscoped,
    folders: [...folders.values()],
    files,
    excluded: scope.excluded,
  };
}
