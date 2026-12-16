// The code-map lint's findings (_plans/functional-areas/functional-area-hierarchy.md, 2.3 per
// decision 1.11), and the listing it prints. `apps/api/scripts/code-map-lint.ts` does the I/O —
// compile, list the files, read the read sets' sizes, read the tooling configs — and prints
// what this returns.
//
// Three severities, because they mean different things to whoever authored the map:
//
//   ERROR     the map does not mean what it says. Everything the compiler put in `errors`
//             (a loosened floor in either format; with a central list every hierarchy
//             error, which makes the map invalid), and, once a central list exists, a
//             source file no functional area claims and a hub that is not a file.
//   WARNING   the map is stale or sloppy: everything the compiler put in `warnings`, and a
//             listed functional area that covers no code at all.
//   ADVISORY  printed, never failing: a read set over the bound, and a map on the older
//             format.
//
// Exit 1 on an error or a warning (`lintExitCode`); an advisory never fails the lint.
//
// PURE AND SYNC, like the rest of this folder: an index, a path list and the sizes the script
// measured in, findings and lines out.

import type { AreaDefinition, CompiledArea, CompiledAreaIndex } from '@rogo/api-schemas';
import { dirOf } from '@rogo/api-schemas/primitives';

import { DEFAULT_SPEC_PATTERNS } from '../../../shared/core/domain/spec-patterns.js';
import { isTestFile } from '../../../shared/core/domain/test-files.js';
import { FUNCTIONAL_AREA_LIST_PATH } from './area-map.js';
import {
  areasOf,
  coverageIdsOf,
  coveredLabels,
  definitionsOf,
  descendantsOf,
  fileEntriesOf,
} from './hierarchy.js';
import { declaredAreas, governingPolicy, resolveLabels, unclaimedFiles } from './labels.js';
import { resolveReadScope } from './read-scope.js';

// Where a repository keeps its source: a file under one of these that no functional area
// claims is an error once a central list exists. The common single-package layout (a top-level
// `src/`, `lib/` or `app/`), then Rogo's own — the same roots the folder mapping was checked
// against (`_plans/functional-areas/scripts/check-folder-mapping.py`, decision 1.6). `*` is one
// path segment. A file outside every root gets no unclaimed-source error; it is still listed by
// `--unclaimed`.
export const SOURCE_ROOTS: readonly string[] = [
  'src',
  'lib',
  'app',
  'apps/*/src',
  'apps/*/test',
  'apps/*/scripts',
  'apps/*/prisma',
  'packages/*/src',
  'scripts',
  'skills',
  'harness-runtimes',
  'docker',
];

// Character count as a token proxy (R7.1): a functional area whose read set does not fit in a
// context window cannot be used to scope a change to. ~200k chars is roughly 50k tokens — large
// but still readable; past it, the area wants splitting. An advisory since 1.11: the read scope
// is advisory too, and splitting is a judgement, not a defect a gate can refuse.
export const READ_COST_BOUND_CHARS = 200_000;

export interface CodeMapFindings {
  errors: string[];
  warnings: string[];
  advisories: string[];
}

/** One functional area's measured read set. `chars` null = not measured (too many files). */
export interface MeasuredArea {
  id: string;
  files: number;
  chars: number | null;
}

/** Whether the index is the central-list format (an unreadable branch counts as one). */
export function isCentral(index: CompiledAreaIndex): boolean {
  return index.format === 'central' || index.format === 'unreadable';
}

export function codeMapFindings(
  index: CompiledAreaIndex,
  allPaths: readonly string[],
  measured: readonly MeasuredArea[],
): CodeMapFindings {
  const errors = [...index.errors];
  const warnings = [...index.warnings];
  const advisories: string[] = [];
  if (isCentral(index)) {
    errors.push(...unclaimedSourceErrors(index, allPaths), ...missingHubErrors(index, allPaths));
    warnings.push(...coverlessDefinitionWarnings(index));
  } else {
    advisories.push(
      `no ${FUNCTIONAL_AREA_LIST_PATH}: this map is on the older format (functional areas defined in folder policies). It compiles as before; converting it is the owner's change, made with /rogo-code-map`,
    );
  }
  advisories.push(...readCostAdvisories(index, measured));
  return { errors, warnings, advisories };
}

/** 1 on any error or warning, 0 otherwise — advisories never fail. */
export function lintExitCode(findings: Pick<CodeMapFindings, 'errors' | 'warnings'>): 0 | 1 {
  return findings.errors.length + findings.warnings.length > 0 ? 1 : 0;
}

// ── errors ─────────────────────────────────────────────────────────────────

// One error per folder holding source files no functional area claims: governed by the root's
// policy alone (the root names `shared`, which claims nothing there), sitting below a
// `coversSubfolders: false` folder, or under a policy that names and inherits nothing.
function unclaimedSourceErrors(index: CompiledAreaIndex, allPaths: readonly string[]): string[] {
  const byDir = new Map<string, { count: number; reason: string }>();
  for (const filePath of unclaimedFiles(index, allPaths)) {
    if (!isUnderSourceRoot(filePath)) continue;
    const dir = dirOf(filePath);
    const known = byDir.get(dir);
    if (known === undefined) {
      byDir.set(dir, { count: 1, reason: unclaimedReason(index, filePath) });
    } else {
      known.count += 1;
    }
  }
  return [...byDir.entries()]
    .toSorted((a, b) => a[0].localeCompare(b[0]))
    .map(
      ([dir, { count, reason }]) =>
        `${dir}/: ${String(count)} source file(s) no functional area claims — ${reason}`,
    );
}

function unclaimedReason(index: CompiledAreaIndex, filePath: string): string {
  const entry = governingPolicy(index, filePath);
  if (entry === null) return 'no policy governs it; point the folder at a functional area';
  if (entry.dir === '') {
    return 'governed only by the root policy; point the folder at its functional area, or at `shared` on purpose';
  }
  if (!entry.coversSubfolders && dirOf(filePath) !== entry.dir) {
    return `${entry.dir}/ keeps its functional areas to its own files (coversSubfolders: false); give this folder a policy naming its own`;
  }
  return `${entry.sourceFile} names no functional area and inherits none`;
}

function missingHubErrors(index: CompiledAreaIndex, allPaths: readonly string[]): string[] {
  const files = new Set(allPaths);
  return [...new Set(index.hubs)]
    .filter((hub) => !files.has(hub))
    .map((hub) => `${FUNCTIONAL_AREA_LIST_PATH}: hub "${hub}" is not a file in this repository`);
}

// ── warnings ───────────────────────────────────────────────────────────────

// A listed functional area that covers no code: no folder and no `files:` entry names it,
// nothing is under it, and nothing above it has a folder to lend it. A folderless leaf under a parent with coverage is
// fine — it reads its parent's files — and a cross-cutting one applies alongside others.
function coverlessDefinitionWarnings(index: CompiledAreaIndex): string[] {
  return definitionsOf(index)
    .filter(
      (definition) =>
        !definition.crossCutting &&
        definition.dirs.length === 0 &&
        (definition.files ?? []).length === 0 &&
        descendantsOf(index, definition.id).length === 0 &&
        coverageIdsOf(index, definition.id).length === 0,
    )
    .map(
      (definition) =>
        `${FUNCTIONAL_AREA_LIST_PATH}: "${definition.id}" covers no code — no folder names it, nothing is under it, and no functional area above it has a folder; point a folder at it, or place it under one that has`,
    );
}

// ── advisories ─────────────────────────────────────────────────────────────

function readCostAdvisories(index: CompiledAreaIndex, measured: readonly MeasuredArea[]): string[] {
  const out: string[] = [];
  for (const area of measured) {
    if (area.chars === null || area.chars <= READ_COST_BOUND_CHARS) continue;
    const below = descendantsOf(index, area.id).length;
    const grouping = below > 0 ? `, with the ${String(below)} functional area(s) below it` : '';
    out.push(
      `${area.id}: read set is ${formatChars(area.chars)} across ${String(area.files)} files${grouping}, spec and test files not counted — over the ~200k-character bound; too large to scope a change to, split it along a functional seam`,
    );
  }
  return out;
}

// ── read sets ──────────────────────────────────────────────────────────────

/** Whether a path is a spec or test file, which the read bound does not count (decision 1.11): a
 *  test file by the shared classifier (`isTestFile`, one-citation-reader-and-shared-helpers 7.1,
 *  on the default spec patterns — the lint reads no repository settings), or test support: anything
 *  under a `test/` or `__fakes__/` folder (a fixture or a fake is no test, and no change is scoped
 *  by one either). */
export function isSpecOrTest(filePath: string): boolean {
  if (isTestFile(filePath, DEFAULT_SPEC_PATTERNS)) return true;
  return filePath
    .split('/')
    .slice(0, -1)
    .some((segment) => segment === 'test' || segment === '__fakes__');
}

/** Whether a path sits under one of `SOURCE_ROOTS`. */
export function isUnderSourceRoot(filePath: string): boolean {
  const segments = filePath.split('/');
  return SOURCE_ROOTS.some((root) => {
    const pattern = root.split('/');
    return (
      segments.length > pattern.length &&
      pattern.every((part, i) => part === '*' || part === segments.at(i))
    );
  });
}

/**
 * Each defined functional area's measured read set: what an activity is pointed at for it
 * (`resolveReadScope` over its coverage — a parent's descendants included, a folderless
 * leaf's nearest ancestor's) minus spec and test files. In the index's definition order.
 *
 * One pass over the files, not one per functional area: every file's claim is resolved once,
 * then each area takes the files claimed by anything it covers — the same answer as
 * `filesForAreas`, at a central list's size.
 */
export function readSets(
  index: CompiledAreaIndex,
  allPaths: readonly string[],
): { id: string; files: string[] }[] {
  const claimed = resolveReadScope(index, null, allPaths)
    .files.filter((filePath) => !isSpecOrTest(filePath))
    .map((filePath) => ({ filePath, ids: resolveLabels(index, filePath).areas }));
  return definitionsOf(index).map((definition) => {
    const covering = new Set(coverageIdsOf(index, definition.id));
    return {
      id: definition.id,
      files: claimed
        .filter((file) => file.ids.some((id) => covering.has(id)))
        .map((file) => file.filePath),
    };
  });
}

export function formatChars(chars: number): string {
  if (chars < 1000) return `${String(chars)} chars`;
  if (chars < 1_000_000) return `${(chars / 1000).toFixed(1)}k chars`;
  return `${(chars / 1_000_000).toFixed(1)}M chars`;
}

// ── the listing ────────────────────────────────────────────────────────────

/**
 * One line per defined functional area — in tree order, indented by depth — with its depth,
 * parent, folders, the labels it answers to and its measured read set; then, in the older
 * format, its features. Central format: labels are the strictest over what it covers; older
 * format: its defining folder's, with that folder's file named, as before.
 */
export function functionalAreaLines(
  index: CompiledAreaIndex,
  measured: readonly MeasuredArea[],
): string[] {
  const central = isCentral(index);
  const costOf = new Map(measured.map((area) => [area.id, area]));
  const lines: string[] = [];
  for (const area of treeOrder(declaredAreas(index))) {
    const parts = [
      `depth=${String(area.depth)}`,
      area.parent === null ? null : `parent=${area.parent}`,
      `dirs=${area.dirs.length === 0 ? 'none' : area.dirs.map((dir) => folderLabel(dir)).join(',')}`,
      area.files.length === 0 ? null : `files=${area.files.join(',')}`,
      area.crossCutting ? 'cross-cutting' : null,
      formerlyOf(index, area.area),
      ...labelParts(central ? (coveredLabels(index, area.area) ?? area) : area),
      costLabel(costOf.get(area.area)),
      central ? null : `[${area.sourceFile}]`,
    ].filter((part) => part !== null);
    lines.push(`${'  '.repeat(area.depth)}${area.area} — ${area.name}  ${parts.join(' ')}`);
    for (const feature of area.features) lines.push(`${'  '.repeat(area.depth)}  · ${feature}`);
  }
  return lines;
}

/** One line per policy folder: what it belongs to, whether that reaches its subfolders, and
 *  the labels it resolves to; under it, one indented line per `files:` entry and the
 *  functional areas it names (its labels are the folder's). */
export function policyFolderLines(index: CompiledAreaIndex): string[] {
  return index.areas.flatMap((entry) => {
    const ids = areasOf(entry);
    const parts = [
      entry.coversSubfolders ? null : 'coversSubfolders=false',
      ...labelParts(entry),
    ].filter((part) => part !== null);
    return [
      `${folderLabel(entry.dir)} → ${ids.length === 0 ? '(unclaimed)' : ids.join(', ')}  ${parts.join(' ')}`,
      ...fileEntriesOf(entry)
        .toSorted((a, b) => a.path.localeCompare(b.path))
        .map((file) => `  ${file.path} → ${file.areas.join(', ')}`),
    ];
  });
}

type Labels = Pick<CompiledArea, 'sensitivity' | 'rigor' | 'maturity' | 'contractSurface' | 'risk'>;

function labelParts(labels: Labels): (string | null)[] {
  return [
    `sensitivity=${labels.sensitivity}`,
    labels.rigor === null ? null : `rigor=${labels.rigor}`,
    labels.maturity === null ? null : `maturity=${labels.maturity}`,
    labels.contractSurface ? 'contractSurface=true' : null,
    labels.risk === null ? null : `risk=${labels.risk}`,
  ];
}

function formerlyOf(index: CompiledAreaIndex, id: string): string | null {
  const formerly = definitionsOf(index).find((definition) => definition.id === id)?.formerly ?? [];
  return formerly.length === 0 ? null : `formerly=${formerly.join(',')}`;
}

function costLabel(area: MeasuredArea | undefined): string | null {
  if (area === undefined) return null;
  const files = `${String(area.files)} files`;
  return area.chars === null ? `${files} (not measured)` : `${files}, ${formatChars(area.chars)}`;
}

// Roots in their order, each followed by everything under it, depth first; anything a broken
// parent left unreached comes last, in its order.
function treeOrder<T extends Pick<AreaDefinition, 'parent'> & { area: string }>(
  areas: readonly T[],
): T[] {
  const ids = new Set(areas.map((area) => area.area));
  const childrenOf = new Map<string | null, T[]>();
  for (const area of areas) {
    const parent = area.parent !== null && ids.has(area.parent) ? area.parent : null;
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), area]);
  }
  const out: T[] = [];
  const seen = new Set<string>();
  const visit = (area: T): void => {
    if (seen.has(area.area)) return;
    seen.add(area.area);
    out.push(area);
    for (const child of childrenOf.get(area.area) ?? []) visit(child);
  };
  for (const root of childrenOf.get(null) ?? []) visit(root);
  for (const area of areas) visit(area);
  return out;
}

function folderLabel(dir: string): string {
  return dir === '' ? './' : `${dir}/`;
}
