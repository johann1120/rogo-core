// Code-map compiler: finds every `_rogo/policy.yaml`, and the central list
// `_rogo/functional-area-list.yaml` when the repository has one, and folds
// them into one flat CompiledAreaIndex. Scattered authoring, compiled central
// consumption — the intake analyst (and the intake surface's area picker)
// need the whole map up front, so inheritance happens HERE, not at read time.
//
// A policy file governs THE FOLDER IT SITS IN AND EVERYTHING UNDER IT. There
// are no path patterns: the file's location is its scope. A folder with no
// file of its own inherits from the nearest ancestor that has one.
//
// Per-file areas (central list only): a policy's `files:` map names a path
// under its folder — a file or a subfolder, at any depth — and gives it its
// own functional areas; the folder's `functionalAreas` stay the default, and
// every label is the folder's. Compiled into the entry's `fileEntries`,
// repo-root-relative, most specific first. A path that does not exist, or that
// a deeper policy governs (so the entry never applies), is an error; an id the
// list does not define is a hierarchy error, as for a folder.
//
// Two formats (_plans/functional-areas/functional-area-hierarchy.md, Phase 2):
//   - the central list, `format: 'central'`: the list DEFINES every
//     functional area (id, name, purpose, parent, cross-cutting, former ids)
//     and a folder's policy only points at ids, any number, at any level.
//     Anything that would leave the hierarchy untrustworthy is an error (and
//     a `hierarchyErrors` entry: the index is invalid). A list that does not
//     parse is still `central` — never the permissive no-map state.
//   - the old format, no list: the shallowest folder naming an id defines it,
//     and every field compiles exactly as it always has (`format: 'folders'`,
//     or `'none'` when no policy file had anything to say — an empty file
//     says nothing; one that cannot be read or does not parse does, so a map
//     whose every file is broken is `folders` with no ids, never `none`).
//     Definitions are derived from the defining folders.
//
// Two sources share one fold: `compileAreaIndex` walks a worktree on disk;
// `compileAreaIndexFromFiles` compiles from an in-memory file listing (the
// repo's default branch read out of the bare clone — no worktree exists yet
// at compose time). Both read the list.
//
// `listRepoFiles` here is the other half of the same agreement: it lists what
// the repo would TRACK, honouring `.gitignore` (see `gitignore.ts`), so build
// caches, editor scratch and worktree copies are neither reported as
// unclaimed code nor put in a CR's read scope.
//
// Lint findings (bad yaml, schema violations, unknown parents in the old
// format) become `warnings`, never throws — a broken policy file must not take
// the assessment down. A folder LOWERING an inherited floor is an `error`: the
// field is ignored and CI refuses the map.

// Lives OUTSIDE any activity folder on purpose: the compiled map is
// repo-level infrastructure, read by the org routes, the intake analyst and
// the design-stage triage gate alike.

/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the worktree root */

import type { Dirent } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import type {
  AreaDefinition,
  CompiledArea,
  CompiledAreaIndex,
  FunctionalAreaList,
  PolicyFile,
} from '@rogo/api-schemas';
import {
  functionalAreaListSchema,
  POLICY_DEFINITION_KEYS,
  policyFileSchema,
  RIGOR_ORDER,
  SENSITIVITY_ORDER,
  schemaIssuesOf,
} from '@rogo/api-schemas';
import { errorMessage, isUnder, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { parse as parseYaml } from 'yaml';
import { noteReadFailure, nullOnReadFailure } from '../read-failure.js';
import type { IgnoreScope } from './gitignore.js';
import { compileGitignore, isIgnored } from './gitignore.js';
import { folderDefinitions } from './hierarchy.js';

export const POLICY_FILE = 'policy.yaml';
export const ROGO_DIR = '_rogo';
// The central list: at the repository root, and nowhere else.
export const FUNCTIONAL_AREA_LIST_PATH = `${ROGO_DIR}/functional-area-list.yaml`;
// Never walked, so never mapped: a proposal to put an area in one of these
// would compile to nothing. Exported for the design gate to refuse up front.
export const SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm', 'dist', 'build', '.next']);
// Runaway-repo backstop; a real map is dozens of folders, not thousands.
const MAX_POLICY_FILES = 500;

interface FoundPolicy {
  // Repo-root-relative directory the file governs ('' = repo root).
  dir: string;
  sourceFile: string;
  parsed: PolicyFile;
  // The definition keys the file carries as written (`POLICY_DEFINITION_KEYS`).
  definitionKeys: string[];
}

// The central list as found: absent, or there — with its text, or null when
// it is there but could not be read.
type ListSource = { present: false } | { present: true; raw: string | null };

export async function compileAreaIndex(worktreePath: string): Promise<CompiledAreaIndex> {
  // An unreadable policy is still "could not be read — ignored" in the warnings; the read
  // failure is logged (16.2).
  const policies = await readPolicies(await findPolicyFiles(worktreePath), (sourceFile) =>
    readFile(path.join(worktreePath, sourceFile), 'utf8').catch(
      nullOnReadFailure('code_map.policy.unreadable', { path: sourceFile }),
    ),
  );
  const existing = new Set<string>();
  for (const filePath of fileEntryPaths(policies.found)) {
    const there = await stat(path.join(worktreePath, filePath)).then(
      () => true,
      (error: unknown) => {
        noteReadFailure('code_map.file_entry.stat_failed', error, { path: filePath }, [
          'ENOENT',
          'ENOTDIR',
        ]);
        return false;
      },
    );
    if (there) existing.add(filePath);
  }
  return compile(policies, await listOnDisk(worktreePath), existing);
}

// Compile from a full branch file listing + a reader — used by the
// per-repository area-map endpoint, where no worktree exists yet.
export async function compileAreaIndexFromFiles(
  allPaths: string[],
  read: (relPath: string) => Promise<string | null>,
): Promise<CompiledAreaIndex> {
  const sourceFiles = allPaths
    .filter((p) => p === `${ROGO_DIR}/${POLICY_FILE}` || p.endsWith(`/${ROGO_DIR}/${POLICY_FILE}`))
    .slice(0, MAX_POLICY_FILES)
    .toSorted((a, b) => a.localeCompare(b));
  const policies = await readPolicies(sourceFiles, read);
  // The listing says whether the list exists; a reader that then cannot
  // produce it is a broken list, never an absent one.
  const list: ListSource = allPaths.includes(FUNCTIONAL_AREA_LIST_PATH)
    ? { present: true, raw: await read(FUNCTIONAL_AREA_LIST_PATH) }
    : { present: false };
  return compile(policies, list, existingIn(allPaths, fileEntryPaths(policies.found)));
}

// Which of `wanted` the listing has: as a file, or as a folder holding one (`isUnder`). Both sides
// are repo paths, so the `startsWith` pretest only skips, cheaply, paths `isUnder` refuses — this
// runs per listed path per `files:` entry.
function existingIn(allPaths: readonly string[], wanted: readonly string[]): Set<string> {
  const existing = new Set<string>();
  if (wanted.length === 0) return existing;
  const listed = new Set(allPaths);
  for (const candidate of wanted) {
    if (
      listed.has(candidate) ||
      allPaths.some((p) => p.startsWith(candidate) && isUnder(p, candidate))
    ) {
      existing.add(candidate);
    }
  }
  return existing;
}

// Every repo-root-relative path a policy's `files:` names.
function fileEntryPaths(found: readonly FoundPolicy[]): string[] {
  return [
    ...new Set(
      found.flatMap((entry) =>
        Object.keys(entry.parsed.files ?? {}).map((key) => fileEntryPath(entry.dir, key)),
      ),
    ),
  ];
}

// A `files:` key, relative to the policy's folder, as a repo-root-relative
// path: the key read as a repo path (`normalizeRepoPath` — `./`, `\`, `//` and
// a trailing `/` go), joined under the folder. A key that is not one (the
// policy schema refuses it, `isPolicyFileKey`) is joined as written.
function fileEntryPath(dir: string, key: string): string {
  const relative = normalizeRepoPath(key) ?? key;
  if (relative === '') return dir;
  return dir === '' ? relative : `${dir}/${relative}`;
}

// The policy files as read: what parsed, the findings, and whether any file
// had something to say. A file that cannot be read, or does not parse, says
// something — only no file, or empty ones, leaves a repository without a map.
interface ReadPolicies {
  found: FoundPolicy[];
  warnings: string[];
  seen: boolean;
}

async function readPolicies(
  sourceFiles: string[],
  read: (relPath: string) => Promise<string | null>,
): Promise<ReadPolicies> {
  const policies: ReadPolicies = { found: [], warnings: [], seen: false };
  for (const sourceFile of sourceFiles) {
    const raw = await read(sourceFile);
    if (raw === null) {
      policies.warnings.push(`${sourceFile}: could not be read — ignored`);
      policies.seen = true;
      continue;
    }
    const parsed = parsePolicySource(sourceFile, raw, policies.warnings);
    if (parsed !== null) policies.seen = true;
    policies.found.push(...(parsed ?? []));
  }
  return policies;
}

async function listOnDisk(root: string): Promise<ListSource> {
  try {
    return {
      present: true,
      raw: await readFile(path.join(root, FUNCTIONAL_AREA_LIST_PATH), 'utf8'),
    };
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    noteReadFailure('code_map.list.unreadable', error, { path: FUNCTIONAL_AREA_LIST_PATH }, [
      'ENOENT',
      'ENOTDIR',
    ]);
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? { present: false }
      : { present: true, raw: null };
  }
}

function compile(
  { found, warnings, seen }: ReadPolicies,
  list: ListSource,
  existing: ReadonlySet<string>,
): CompiledAreaIndex {
  const errors: string[] = [];
  if (list.present) return compileCentral(found, list.raw, { warnings, errors, existing });
  const areas = foldPolicies(found, warnings, errors);
  // The definer and the joining folders each NAME their id (a folder naming
  // one always carries it); a folder that inherits it does not.
  const naming = new Set(
    found.filter((entry) => entry.parsed.functionalArea !== undefined).map((entry) => entry.dir),
  );
  return {
    // `none` only when no policy file had anything to say: a map whose every
    // file is broken is a broken map, never the permissive no-map state.
    format: seen ? 'folders' : 'none',
    areas,
    definitions: folderDefinitions(areas, (entry) => naming.has(entry.dir)),
    hubs: [],
    warnings,
    errors,
    hierarchyErrors: [],
  };
}

// ── parse ──────────────────────────────────────────────────────────────────

// `null` for an empty file; `[]` for one that says something but does not
// parse (its warning pushed).
function parsePolicySource(
  sourceFile: string,
  raw: string,
  warnings: string[],
): FoundPolicy[] | null {
  let value: unknown;
  try {
    value = parseYaml(raw);
  } catch (error) {
    warnings.push(`${sourceFile}: invalid YAML — ${errorMessage(error)}`);
    return [];
  }
  // An empty file is a folder with nothing to say, not a fault.
  if (value === null || value === undefined) return null;
  const parsed = policyFileSchema.safeParse(value);
  if (!parsed.success) {
    warnings.push(`${sourceFile}: schema invalid — ${describeIssues(parsed.error.issues)}`);
    return [];
  }
  const dir = path.dirname(path.dirname(sourceFile)); // strip `_rogo/<file>`
  // On the raw object: the schema fills `features` and `crossCutting` with
  // defaults, so the parsed one cannot tell a written key from an absent one.
  const definitionKeys =
    typeof value === 'object' && !Array.isArray(value)
      ? POLICY_DEFINITION_KEYS.filter((key) => key in value)
      : [];
  return [{ dir: dir === '.' ? '' : dir, sourceFile, parsed: parsed.data, definitionKeys }];
}

function describeIssues(issues: readonly { path: PropertyKey[]; message: string }[]): string {
  return schemaIssuesOf(issues, { separator: '; ', cap: 3, root: '' });
}

// ── fold: the old format ───────────────────────────────────────────────────

function foldPolicies(found: FoundPolicy[], warnings: string[], errors: string[]): CompiledArea[] {
  // Shallow-first so an ancestor is always compiled before its descendants.
  found.sort(shallowFirst);

  // The folder that first (most shallowly) names an area DEFINES it. A later
  // folder naming the same id JOINS it — "Invoicing" spanning server/ and
  // web/ is the normal case, not a fault — and takes the area's definition
  // (name, purpose, features, tree position) from the definer, so the picker
  // and the read scope see one area with two folders. Only a joining folder
  // that ALSO carries its own definition is a warning: that second definition
  // is ignored, and its author should know.
  const areas: CompiledArea[] = [];

  for (const entry of found) {
    const own = entry.parsed;
    if (own.functionalAreas !== undefined) {
      warnings.push(
        `${entry.sourceFile}: functionalAreas is read only with a central list (${FUNCTIONAL_AREA_LIST_PATH}) — ignored; name one functionalArea here, or add the list`,
      );
    }
    if (own.files !== undefined) {
      warnings.push(
        `${entry.sourceFile}: files is read only with a central list (${FUNCTIONAL_AREA_LIST_PATH}) — ignored; give those files a folder policy of their own, or add the list`,
      );
    }
    const wanted = own.functionalArea;
    const definer =
      wanted === undefined ? null : (areas.find((candidate) => candidate.area === wanted) ?? null);
    const redefines =
      own.name !== undefined || own.purpose !== undefined || own.features.length > 0;
    if (definer !== null && redefines) {
      warnings.push(
        `${entry.sourceFile}: functionalArea "${definer.area ?? ''}" is already defined in ${definer.sourceFile} — this folder joins that area; its own name, purpose and features are ignored`,
      );
    }
    areas.push(foldFolder(entry, nearestAncestor(areas, entry.dir), definer, errors));
  }
  return resolveTree(areas, warnings);
}

// One old-format folder: its own area and definition, else the definer's,
// else what its ancestor passes down — everything, unless that ancestor's
// policy keeps its functional area to its own folder. Labels inherit either
// way.
function foldFolder(
  entry: FoundPolicy,
  ancestor: CompiledArea | null,
  definer: CompiledArea | null,
  errors: string[],
): CompiledArea {
  const own = entry.parsed;
  const passed = ancestor?.coversSubfolders === true ? ancestor : null;
  const area = own.functionalArea ?? passed?.area ?? null;
  return {
    dir: entry.dir,
    areas: area === null ? [] : [area],
    area,
    coversSubfolders: own.coversSubfolders ?? true,
    name: definer?.name ?? own.name ?? passed?.name ?? area ?? '',
    purpose: definer?.purpose ?? own.purpose ?? passed?.purpose ?? '',
    features:
      definer?.features ?? (own.features.length > 0 ? own.features : (passed?.features ?? [])),

    ...foldLabels(entry, ancestor, errors),

    parent: definer === null ? (own.parent ?? null) : definer.parent,
    crossCutting: definer === null ? own.crossCutting : definer.crossCutting,
    depth: 0, // filled in by resolveTree, once every area is known
    sourceFile: entry.sourceFile,
  };
}

// The rules for touching a folder's code, folded over its nearest ancestor's:
// floors only tighten, the overridable labels take the folder's own value.
// The same in both formats.
function foldLabels(
  entry: FoundPolicy,
  ancestor: CompiledArea | null,
  errors: string[],
): Pick<CompiledArea, 'sensitivity' | 'rigor' | 'maturity' | 'contractSurface' | 'risk'> {
  const own = entry.parsed;
  return {
    sensitivity:
      inheritFloor(own.sensitivity, ancestor?.sensitivity ?? null, SENSITIVITY_ORDER, (o, i) => {
        errors.push(
          `${entry.sourceFile}: sensitivity "${o}" is looser than the inherited floor "${i}" — a folder may only make a floor stricter; keeping "${i}"`,
        );
      }) ?? 'normal',
    rigor: inheritFloor(own.rigor, ancestor?.rigor ?? null, RIGOR_ORDER, (o, i) => {
      errors.push(
        `${entry.sourceFile}: rigor "${o}" is looser than the inherited floor "${i}" — a folder may only make a floor stricter; keeping "${i}"`,
      );
    }),
    maturity: own.maturity ?? ancestor?.maturity ?? null,
    contractSurface: own.contractSurface ?? ancestor?.contractSurface ?? false,
    risk: own.risk ?? ancestor?.risk ?? null,
  };
}

// A FLOOR inherits down and a folder may only make it STRICTER. Loosening is
// not applied — the inherited value stands — because a nested folder that
// could lower a floor is a silent way out of a constraint set on purpose.
function inheritFloor<T extends string>(
  own: T | undefined,
  ancestor: T | null,
  order: readonly T[],
  onLoosening: (own: T, ancestor: T) => void,
): T | null {
  if (own === undefined) return ancestor;
  if (ancestor === null) return own;
  if (order.indexOf(own) < order.indexOf(ancestor)) {
    onLoosening(own, ancestor);
    return ancestor;
  }
  return own;
}

// Resolve the declared AREA parent tree: compute each entry's depth, and
// demote a parent reference naming an unknown or cyclic area to top-level so
// a bad file never hides an area from the picker.
function resolveTree(areas: CompiledArea[], warnings: string[]): CompiledArea[] {
  const byArea = new Map<string, CompiledArea>();
  for (const entry of areas) {
    if (entry.area !== null && !byArea.has(entry.area)) byArea.set(entry.area, entry);
  }

  return areas.map((entry) => {
    let depthCount = 0;
    let cursor = entry.parent;
    const visited = new Set<string>(entry.area === null ? [] : [entry.area]);

    while (cursor !== null) {
      if (!byArea.has(cursor)) {
        warnings.push(
          `${entry.sourceFile}: parent "${cursor}" is not a declared area — treating it as top-level`,
        );
        return { ...entry, parent: null, depth: 0 };
      }
      if (visited.has(cursor)) {
        warnings.push(
          `${entry.sourceFile}: parent cycle through "${cursor}" — treating it as top-level`,
        );
        return { ...entry, parent: null, depth: 0 };
      }
      visited.add(cursor);
      depthCount += 1;
      cursor = byArea.get(cursor)?.parent ?? null;
    }
    return { ...entry, depth: depthCount };
  });
}

// ── fold: the central list ─────────────────────────────────────────────────

function compileCentral(
  found: FoundPolicy[],
  raw: string | null,
  {
    warnings,
    errors,
    existing,
  }: { warnings: string[]; errors: string[]; existing: ReadonlySet<string> },
): CompiledAreaIndex {
  const hierarchyErrors: string[] = [];
  const fail = (message: string): void => {
    errors.push(message);
    hierarchyErrors.push(message);
  };
  const list = parseList(raw, fail);
  const definitions = list === null ? [] : listDefinitions(list, fail, warnings);
  const areas = foldCentral(found, definitions, {
    listRead: list !== null,
    fail,
    errors,
    existing,
  });
  return {
    format: 'central',
    areas,
    definitions,
    hubs: list?.hubs ?? [],
    warnings,
    errors,
    hierarchyErrors,
  };
}

function parseList(raw: string | null, fail: (message: string) => void): FunctionalAreaList | null {
  if (raw === null) {
    fail(`${FUNCTIONAL_AREA_LIST_PATH}: could not be read`);
    return null;
  }
  let value: unknown;
  try {
    value = parseYaml(raw);
  } catch (error) {
    fail(`${FUNCTIONAL_AREA_LIST_PATH}: invalid YAML — ${errorMessage(error)}`);
    return null;
  }
  if (value === null || value === undefined) {
    fail(`${FUNCTIONAL_AREA_LIST_PATH}: empty — it must hold \`functionalAreas:\``);
    return null;
  }
  const parsed = functionalAreaListSchema.safeParse(value);
  if (!parsed.success) {
    fail(`${FUNCTIONAL_AREA_LIST_PATH}: schema invalid — ${describeIssues(parsed.error.issues)}`);
    return null;
  }
  return parsed.data;
}

// The list's entries as definitions, in its order. A repeated id keeps its
// first entry. An unknown parent, or every member of a parent cycle, is
// shown at the top level (parent null, depth 0) — so the tree still draws —
// and the error makes the index invalid, so nothing acts on the demotion.
function listDefinitions(
  list: FunctionalAreaList,
  fail: (message: string) => void,
  warnings: string[],
): AreaDefinition[] {
  const entries = new Map<string, ListEntry>();
  for (const entry of list.functionalAreas) {
    if (entries.has(entry.id)) {
      fail(
        `${FUNCTIONAL_AREA_LIST_PATH}: functional area "${entry.id}" is listed more than once — the later entry is ignored`,
      );
      continue;
    }
    entries.set(entry.id, entry);
  }
  const parentOf = validParents(entries, fail);

  for (const entry of entries.values()) {
    for (const former of entry.formerly) {
      if (!entries.has(former)) continue;
      warnings.push(
        `${FUNCTIONAL_AREA_LIST_PATH}: "${entry.id}" lists "${former}" as a former id, but "${former}" is a current one — it resolves to itself`,
      );
    }
  }

  return [...entries.values()].map((entry) => ({
    id: entry.id,
    name: entry.name,
    purpose: entry.purpose,
    features: [],
    parent: parentOf.get(entry.id) ?? null,
    depth: depthIn(parentOf, entry.id),
    crossCutting: entry.crossCutting,
    dirs: [],
    formerly: [...new Set(entry.formerly)],
    sourceFile: FUNCTIONAL_AREA_LIST_PATH,
  }));
}

type ListEntry = FunctionalAreaList['functionalAreas'][number];

// Each entry's parent, or null where it is unknown or in a cycle (each an
// error).
function validParents(
  entries: ReadonlyMap<string, ListEntry>,
  fail: (message: string) => void,
): Map<string, string | null> {
  const parentOf = new Map<string, string | null>();
  for (const entry of entries.values()) {
    const parent = entry.parent ?? null;
    if (parent !== null && !entries.has(parent)) {
      fail(
        `${FUNCTIONAL_AREA_LIST_PATH}: "${entry.id}" names parent "${parent}", which the list does not define — shown at the top level`,
      );
      parentOf.set(entry.id, null);
      continue;
    }
    parentOf.set(entry.id, parent);
  }
  for (const cycle of parentCycles(parentOf)) {
    const ring = [...cycle, cycle[0] ?? ''].map((id) => `"${id}"`).join(' → ');
    fail(`${FUNCTIONAL_AREA_LIST_PATH}: parent cycle ${ring} — each shown at the top level`);
    for (const id of cycle) parentOf.set(id, null);
  }
  return parentOf;
}

// Every parent cycle, each once, its members in walk order.
function parentCycles(parentOf: ReadonlyMap<string, string | null>): string[][] {
  const state = new Map<string, 'walking' | 'done'>();
  const cycles: string[][] = [];
  for (const start of parentOf.keys()) {
    const walk: string[] = [];
    let cursor: string | null = start;
    while (cursor !== null && !state.has(cursor)) {
      state.set(cursor, 'walking');
      walk.push(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    // Back on this walk's own path: everything from there on is a ring.
    if (cursor !== null && state.get(cursor) === 'walking') {
      cycles.push(walk.slice(walk.indexOf(cursor)));
    }
    for (const id of walk) state.set(id, 'done');
  }
  return cycles;
}

// Ancestors counted up an acyclic parent map (cycles are already broken; the
// bound is a backstop, never reached).
function depthIn(parentOf: ReadonlyMap<string, string | null>, id: string): number {
  let depthCount = 0;
  let cursor = parentOf.get(id) ?? null;
  while (cursor !== null && depthCount <= parentOf.size) {
    depthCount += 1;
    cursor = parentOf.get(cursor) ?? null;
  }
  return depthCount;
}

// Folders under a central list point at ids; they define nothing. A folder
// naming none takes what its nearest policy ancestor passes down (nothing,
// when that policy sets `coversSubfolders: false`). The folder's `name` and
// tree position are its first functional area's definition. Labels fold
// exactly as in the old format.
function foldCentral(
  found: FoundPolicy[],
  definitions: AreaDefinition[],
  context: {
    listRead: boolean;
    fail: (message: string) => void;
    errors: string[];
    existing: ReadonlySet<string>;
  },
): CompiledArea[] {
  found.sort(shallowFirst);
  const { errors } = context;
  const list: CentralList = {
    byId: new Map(definitions.map((definition) => [definition.id, definition])),
    formerOf: formerIdsOf(definitions),
    listRead: context.listRead,
    fail: context.fail,
  };
  const policyDirs = found.map((entry) => entry.dir);
  const areas: CompiledArea[] = [];
  for (const entry of found) {
    const named = namedIds(entry.parsed);
    pointFolder(entry, named, list);
    const fileEntries = pointFiles(entry, list, {
      policyDirs,
      existing: context.existing,
      errors,
    });
    const ancestor = nearestAncestor(areas, entry.dir);
    const ids = named.length > 0 ? named : passedDown(ancestor, entry.dir);
    const definition = ids[0] === undefined ? undefined : list.byId.get(ids[0]);
    const folder = centralFolder(entry, ids, definition, { ancestor, errors });
    areas.push(fileEntries.length > 0 ? { ...folder, fileEntries } : folder);
  }
  return areas;
}

// A policy's `files:` entries, resolved: each path made repo-root-relative,
// each id it names pointed at its definition (an id the list does not define
// is a hierarchy error, as for a folder), most specific first. A path that is
// not in the repository, or that a deeper policy governs — so the entry can
// never apply — is an error; the entry still compiles (it matches nothing).
function pointFiles(
  entry: FoundPolicy,
  list: CentralList,
  context: { policyDirs: readonly string[]; existing: ReadonlySet<string>; errors: string[] },
): { path: string; areas: string[] }[] {
  const out: { path: string; areas: string[] }[] = [];
  for (const [key, value] of Object.entries(entry.parsed.files ?? {})) {
    const filePath = fileEntryPath(entry.dir, key);
    const where = `${entry.sourceFile}: files: "${key}"`;
    if (out.some((known) => known.path === filePath)) {
      context.errors.push(`${where} names ${filePath} a second time — ignored`);
      continue;
    }
    const ids = [...new Set(value.functionalAreas)];
    for (const id of ids) {
      const definition = list.byId.get(id);
      if (definition !== undefined) {
        definition.files = [...(definition.files ?? []), filePath];
      } else if (list.listRead) {
        list.fail(unknownIdMessage(where, id, list.formerOf.get(id)));
      }
    }
    const deeper = context.policyDirs.find(
      (dir) => dir !== entry.dir && isUnder(dir, entry.dir) && isUnder(filePath, dir),
    );
    if (deeper !== undefined) {
      context.errors.push(
        `${where} never applies — ${deeper}/${ROGO_DIR}/${POLICY_FILE} governs ${filePath}; name it there`,
      );
    } else if (!context.existing.has(filePath)) {
      context.errors.push(`${where} — ${filePath} is not a file or folder in this repository`);
    }
    out.push({ path: filePath, areas: ids });
  }
  return out.toSorted((a, b) => b.path.length - a.path.length || a.path.localeCompare(b.path));
}

interface CentralList {
  byId: ReadonlyMap<string, AreaDefinition>;
  // A former id → every current id listing it.
  formerOf: ReadonlyMap<string, string[]>;
  // False when the list did not parse: no id is known, and it already says why.
  listRead: boolean;
  fail: (message: string) => void;
}

function formerIdsOf(definitions: readonly AreaDefinition[]): Map<string, string[]> {
  const formerOf = new Map<string, string[]>();
  for (const definition of definitions) {
    for (const former of definition.formerly) {
      formerOf.set(former, [...(formerOf.get(former) ?? []), definition.id]);
    }
  }
  return formerOf;
}

// A folder points at the ids it names: each one the list defines gains the
// folder in its `dirs`; anything else, and any definition left in the folder,
// is an error.
function pointFolder(entry: FoundPolicy, named: readonly string[], list: CentralList): void {
  if (entry.definitionKeys.length > 0) {
    list.fail(
      `${entry.sourceFile}: ${entry.definitionKeys.join(', ')} define a functional area — with a central list they belong in ${FUNCTIONAL_AREA_LIST_PATH}; ignored here`,
    );
  }
  for (const id of named) {
    const definition = list.byId.get(id);
    if (definition !== undefined) {
      definition.dirs.push(entry.dir);
    } else if (list.listRead) {
      list.fail(unknownIdMessage(entry.sourceFile, id, list.formerOf.get(id)));
    }
  }
}

// The ids a folder's own policy names: `functionalArea`, then
// `functionalAreas`, without repeats.
function namedIds(own: PolicyFile): string[] {
  const ids = new Set<string>();
  if (own.functionalArea !== undefined) ids.add(own.functionalArea);
  for (const id of own.functionalAreas ?? []) ids.add(id);
  return [...ids];
}

// What a policy folder gives a folder below it, `dir`, that names nothing: the
// most specific of its `files:` entries covering `dir`, else its own
// functional areas (nothing, when it keeps them to its own folder).
function passedDown(ancestor: CompiledArea | null, dir: string): string[] {
  if (ancestor === null) return [];
  for (const file of ancestor.fileEntries ?? []) {
    if (isUnder(dir, file.path)) return file.areas;
  }
  return ancestor.coversSubfolders ? ancestor.areas : [];
}

function unknownIdMessage(
  sourceFile: string,
  id: string,
  current: readonly string[] | undefined,
): string {
  if (current === undefined) {
    return `${sourceFile}: functional area "${id}" is not in ${FUNCTIONAL_AREA_LIST_PATH}`;
  }
  const names = current.map((c) => JSON.stringify(c)).join(' or ');
  return `${sourceFile}: "${id}" is a former id — a folder names the current one: ${names}`;
}

function centralFolder(
  entry: FoundPolicy,
  ids: readonly string[],
  definition: AreaDefinition | undefined,
  inherit: { ancestor: CompiledArea | null; errors: string[] },
): CompiledArea {
  return {
    dir: entry.dir,
    areas: [...ids],
    area: ids[0] ?? null,
    coversSubfolders: entry.parsed.coversSubfolders ?? true,
    name: definition?.name ?? ids[0] ?? '',
    purpose: definition?.purpose ?? '',
    features: [],
    ...foldLabels(entry, inherit.ancestor, inherit.errors),
    parent: definition?.parent ?? null,
    crossCutting: definition?.crossCutting ?? false,
    depth: definition?.depth ?? 0,
    sourceFile: entry.sourceFile,
  };
}

// ── shared ─────────────────────────────────────────────────────────────────

function shallowFirst(a: FoundPolicy, b: FoundPolicy): number {
  return depth(a.dir) - depth(b.dir) || a.dir.localeCompare(b.dir);
}

// Nearest already-compiled entry whose directory is a strict ancestor of
// `dir` — the inheritance source for everything this folder does not declare.
function nearestAncestor(compiled: CompiledArea[], dir: string): CompiledArea | null {
  if (dir === '') return null;
  let best: CompiledArea | null = null;
  for (const entry of compiled) {
    // Strict: a folder does not inherit from its own policy.
    if (entry.dir === dir || !isUnder(dir, entry.dir)) continue;
    if (best === null || depth(entry.dir) > depth(best.dir)) best = entry;
  }
  return best;
}

function depth(dir: string): number {
  return dir === '' ? 0 : dir.split('/').length;
}

// ── walking the repo ───────────────────────────────────────────────────────

// Every repo-root-relative file under `root`, bounded walk. The unclaimed and
// read-cost reports need the whole listing, and it must agree with the policy
// search about what "the repo" is. A listing that reaches it is partial.
export const MAX_LISTED_FILES = 200_000;
const GITIGNORE_FILE = '.gitignore';

interface WalkDir {
  rel: string;
  /** The `.gitignore` files governing this directory, shallowest first. */
  scopes: IgnoreScope[];
}

// The listing is the repo's TRACKABLE files: `.gitignore` is honoured, so
// editor scratch, local caches and worktree copies never reach the unclaimed
// report or a CR's read scope. A repo with no `.gitignore` walks exactly as
// it did before — no rules, nothing ignored.
export async function listRepoFiles(root: string): Promise<string[]> {
  const results: string[] = [];
  const queue: WalkDir[] = [{ rel: '', scopes: [] }];
  while (queue.length > 0 && results.length < MAX_LISTED_FILES) {
    const dir = queue.pop();
    if (dir === undefined) break;
    const entries = await safeReaddir(path.join(root, dir.rel));
    const scopes = await scopesFor(root, dir, entries);
    for (const entry of entries) {
      collectEntry(dir.rel, entry, scopes, queue, results);
    }
  }
  return results.toSorted((a, b) => a.localeCompare(b));
}

// This directory's own `.gitignore`, appended to the inherited ones. Read
// only when the listing already says it is there — one stat-shaped failure
// per directory would otherwise be the walk's dominant cost.
async function scopesFor(root: string, dir: WalkDir, entries: Dirent[]): Promise<IgnoreScope[]> {
  if (!entries.some((entry) => entry.isFile() && entry.name === GITIGNORE_FILE)) return dir.scopes;
  const gitignore = dir.rel === '' ? GITIGNORE_FILE : `${dir.rel}/${GITIGNORE_FILE}`;
  const raw = await readFile(path.join(root, gitignore), 'utf8').catch(
    nullOnReadFailure('code_map.gitignore.unreadable', { path: gitignore }),
  );
  if (raw === null) return dir.scopes;
  return [...dir.scopes, compileGitignore(dir.rel, raw)];
}

// A directory joins the walk unless it is skipped or ignored; a file is
// listed unless it is ignored. Anything else (a symlink, a socket) is neither
// — following links would let a repo list itself forever.
//
// An ignored directory is PRUNED rather than filtered, which is git's own
// rule: a negation cannot re-include a file whose parent directory is
// excluded. It also keeps the walk off trees like `.next/` entirely.
function collectEntry(
  rel: string,
  entry: Dirent,
  scopes: readonly IgnoreScope[],
  queue: WalkDir[],
  results: string[],
): void {
  const childRel = rel === '' ? entry.name : `${rel}/${entry.name}`;
  if (entry.isDirectory()) {
    if (SKIP_DIRS.has(entry.name)) return;
    if (isIgnored(scopes, childRel, true)) return;
    queue.push({ rel: childRel, scopes: [...scopes] });
    return;
  }
  if (entry.isFile() && !isIgnored(scopes, childRel, false)) results.push(childRel);
}

// Every repo-root-relative `**/_rogo/policy.yaml`, bounded walk. It agrees
// with `listRepoFiles` about what "the repo" is: `.gitignore` is honoured, so
// a folder git would not track (a staging copy of a map, a worktree under the
// checkout) holds no policy of this map — as on a branch, where it is absent.
async function findPolicyFiles(root: string): Promise<string[]> {
  const results: string[] = [];
  const queue: WalkDir[] = [{ rel: '', scopes: [] }];
  while (queue.length > 0 && results.length < MAX_POLICY_FILES) {
    const dir = queue.pop();
    if (dir === undefined) break;
    const entries = await safeReaddir(path.join(root, dir.rel));
    const scopes = await scopesFor(root, dir, entries);
    for (const entry of entries) {
      await visitEntry(root, { rel: dir.rel, scopes }, entry, queue, results);
    }
  }
  return results.toSorted((a, b) => a.localeCompare(b));
}

// A `_rogo` dir contributes its policy.yaml (and is never descended into —
// change-requests, docs, … live there); any other dir joins the walk. An
// ignored dir is pruned, as in `collectEntry`.
async function visitEntry(
  root: string,
  dir: WalkDir,
  entry: Dirent,
  queue: WalkDir[],
  results: string[],
): Promise<void> {
  if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) return;
  const childRel = dir.rel === '' ? entry.name : `${dir.rel}/${entry.name}`;
  if (isIgnored(dir.scopes, childRel, true)) return;
  if (entry.name !== ROGO_DIR) {
    queue.push({ rel: childRel, scopes: [...dir.scopes] });
    return;
  }
  const candidate = await policyFileIn(root, childRel);
  if (candidate !== null && !isIgnored(dir.scopes, candidate, false)) results.push(candidate);
}

// A directory that cannot be listed is walked as empty, as always; the failure is
// logged (16.2).
async function safeReaddir(dir: string): Promise<Dirent[]> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch (error) {
    noteReadFailure('code_map.dir.unreadable', error, { path: dir }, ['ENOENT', 'ENOTDIR']);
    return [];
  }
}

async function policyFileIn(root: string, rogoDirRel: string): Promise<string | null> {
  const candidate = `${rogoDirRel}/${POLICY_FILE}`;
  try {
    const info = await stat(path.join(root, candidate));
    return info.isFile() ? candidate : null;
  } catch (error) {
    // No policy.yaml in this _rogo folder — fine. Anything else is still read as
    // none, and logged (16.2).
    noteReadFailure('code_map.policy.stat_failed', error, { path: candidate }, [
      'ENOENT',
      'ENOTDIR',
    ]);
    return null;
  }
}
