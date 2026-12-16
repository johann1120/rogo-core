// The code map as a BRIEF — what an agent is told about the repository's
// functional areas before it works (architect-grooms-the-code-map Phase 1).
//
// The compiled index is one entry per policy FOLDER, resolved for machines.
// A brief is one line per declared AREA, written for a reader who has to
// place new code somewhere: the id to cite, the folders the area governs, what
// it is for, and the process floors that come with touching it. Two readers
// share it — the request-intake analyst, who classifies a request against
// it, and the solution architect, who places each component in it — so the
// line is rendered ONCE here and both prompts say the same thing.
//
// Pure: an already-compiled index in, text out. The compile happens in the
// gatherer that has the worktree.

import type { CodeMapFormat, CompiledAreaIndex, Rigor, Sensitivity } from '@rogo/api-schemas';
import {
  andMore,
  collapseWhitespace,
  dirOf,
  isUnder,
  normalizeRepoPath,
} from '@rogo/api-schemas/primitives';

import { ancestorsOf, coveredLabels } from './hierarchy.js';
import {
  type DeclaredArea,
  declaredAreas,
  hasCodeMap,
  isInvalid,
  unclaimedFiles,
} from './labels.js';

// One declared area, as the brief states it. A projection of `CompiledArea`
// rather than the entry itself, because the brief travels in an AgentContext
// that is serialised into prompts and tickets — it carries what a reader
// needs and nothing a folder-level compile resolved for machines.
export interface AreaBriefEntry {
  area: string;
  name: string;
  purpose: string;
  // Repo-root-relative folder of the area's first policy file; '' is the
  // repository root, or (central format) no folder of its own. Read `dirs`.
  dir: string;
  // Every folder whose own policy names the area, shallowest first; empty
  // for a functional area with no folder of its own
  // (functional-area-hierarchy 2.2).
  dirs: string[];
  // Every path a folder policy's `files:` entry gives the area (a file, or a
  // subfolder), repo-root-relative. Absent when there is none, and on a
  // brief built before per-file areas existed.
  files?: string[];
  features: string[];
  parent: string | null;
  crossCutting: boolean;
  // The floors a change to this functional area meets — the strictest over
  // every folder it covers, its descendants' included, or its nearest
  // ancestor's when it has no folder (`coveredLabels`). What a proposal for a
  // sibling area should be judged against.
  rigor: Rigor | null;
  sensitivity: Sensitivity;
}

export interface AreaMapBrief {
  // Whether the repository HAS a map at all: a central list, or at least one
  // `_rogo/policy.yaml` (`hasCodeMap`). A map may declare no areas — policy
  // files without a `functionalArea`, or a central list that is empty or does
  // not parse — that is a map with nothing in it, which the gate treats as
  // "every area id is unknown", and which the brief has to SAY, or an agent
  // reads whatever other area list it finds in the tree and cites ids the
  // gate has never heard of.
  hasMap: boolean;
  // Which shape the map is: the central list (`central`) or the old
  // folder-defined format (`folders`). Absent on a brief built before it
  // existed, which was always the old format.
  format?: CodeMapFormat;
  // The map cannot be trusted as a hierarchy (`isInvalid`): its central list
  // does not parse, names an id twice, a parent is unknown or in a cycle, a
  // folder names an id the list does not define. Absent on an older brief.
  invalid?: boolean;
  // Declared areas, shallowest first — the order the compiler defined them.
  areas: AreaBriefEntry[];
  // The compiler's lint findings, verbatim. A reader proposing a change to
  // the map should know when the map it sees is already reporting problems.
  warnings: string[];
  // Repo-root-relative FOLDERS no area governs, limited to the part of the
  // repository this change touches (Phase 5). Empty when nothing near the
  // change is unclaimed, or when nothing was asked.
  unclaimedNearChange: string[];
}

// Folders no area governs, limited to the neighbourhood of a change
// (architect-grooms-the-code-map Phase 5): the folders of the paths the
// triage named as where the work is. The whole repository's unclaimed list
// is the lint's job and would be noise here; what the architect needs is
// "the code you are about to touch has no home". Unclaimed is the code map's
// own rule (`unclaimedFiles`): in the central format that includes code only
// the root's policy governs, and code under a `coversSubfolders: false`
// folder that no deeper policy maps.
//
// A seed that looks like a file (a dotted last segment) contributes its
// folder; a seed that looks like a folder contributes itself. Nothing seeds
// → nothing reported, never the whole repository.
const MAX_UNCLAIMED_FOLDERS = 50;

export function unclaimedFoldersNear(
  index: CompiledAreaIndex,
  allPaths: readonly string[],
  seeds: readonly string[],
): string[] {
  const roots = [...new Set(seeds.flatMap((seed) => folderOf(seed) ?? []))];
  if (roots.length === 0) return [];
  const folders = new Set<string>();
  for (const file of unclaimedFiles(index, allPaths)) {
    const folder = folderOf(file);
    if (folder !== null && roots.some((root) => isUnder(folder, root))) folders.add(folder);
  }
  return [...folders].toSorted((a, b) => a.localeCompare(b)).slice(0, MAX_UNCLAIMED_FOLDERS);
}

// The folder a location names, as a repo path: a dotted last segment marks a file, which gives
// its folder; any other location is a folder itself. Null when it is not a repo path.
function folderOf(location: string): string | null {
  const normalized = normalizeRepoPath(location);
  if (normalized === null) return null;
  const last = normalized.split('/').at(-1) ?? '';
  return last.includes('.') ? dirOf(normalized) : normalized;
}

export function areaMapBrief(
  index: CompiledAreaIndex,
  unclaimedNearChange: string[] = [],
): AreaMapBrief {
  return {
    hasMap: hasCodeMap(index),
    format: index.format,
    invalid: isInvalid(index),
    areas: declaredAreas(index).map((entry) => {
      const covered = coveredLabels(index, entry.area);
      return {
        area: entry.area,
        name: entry.name,
        purpose: entry.purpose,
        dir: entry.dir,
        dirs: [...entry.dirs],
        ...(entry.files.length > 0 ? { files: [...entry.files] } : {}),
        features: entry.features,
        parent: entry.parent,
        crossCutting: entry.crossCutting,
        rigor: covered?.rigor ?? entry.rigor,
        sensitivity: covered?.sensitivity ?? entry.sensitivity,
      };
    }),
    warnings: [...index.warnings, ...index.errors],
    unclaimedNearChange,
  };
}

// The one-line form of an area, shared by every prompt that lists the map:
// `- \`id\` — Name (folder/, folder/): purpose (features: …)`.
//
// Every folder whose own policy names the area (`dirs`), shallowest first,
// then every path a `files:` entry gives it, at most MAX_LINE_DIRS in all. A
// functional area with neither says so: it is never "the whole repository"
// (functional-area-hierarchy 2.2). An entry without `dirs` — a brief
// serialized before it existed — reads as before, from `dir`.
const MAX_LINE_DIRS = 5;

export function areaLine(entry: {
  area: string;
  name: string;
  dir: string;
  dirs?: readonly string[];
  files?: readonly string[];
  purpose: string;
  features: readonly string[];
}): string {
  const features = entry.features.length > 0 ? ` (features: ${entry.features.join('; ')})` : '';
  return `- \`${entry.area}\` — ${entry.name} (${whereOf(entry)}): ${entry.purpose}${features}`;
}

function whereOf(entry: {
  dir: string;
  dirs?: readonly string[];
  files?: readonly string[];
}): string {
  if (entry.dirs === undefined) return entry.dir === '' ? 'the whole repository' : `${entry.dir}/`;
  const places = [
    ...entry.dirs.map((dir) => (dir === '' ? 'the repository root' : `${dir}/`)),
    ...(entry.files ?? []),
  ];
  if (places.length === 0) return 'no folder of its own';
  return andMore(places, MAX_LINE_DIRS).join(', ');
}

// A repository's functional areas as one list, for a reader who classifies
// work against them: the cr-intake analyst and the work-item aid that
// suggests functional areas (_plans/functional-areas/functional-area-hierarchy.md,
// 4.4). The hierarchy, indented two spaces a level, each parent before its
// children and the map's order among siblings. The top two levels read as
// `areaLine` (folders, purpose, and in the old format its features; the
// central list has none); deeper ones by id and name only, which keeps a map
// of hundreds of leaves inside the prompt-section budget
// (test/unit/governance/intake-area-list-budget.spec.ts). A cross-cutting one is marked.
//
// Every declared functional area is listed once. One the tree cannot place —
// a parent cycle, in a map that is invalid for it — is listed at the top
// level after the rest, with whatever it leads.
const NAME_ONLY_FROM_DEPTH = 2;

export function areaListLines(index: CompiledAreaIndex): string[] {
  const entries = declaredAreas(index);
  const declared = new Set(entries.map((entry) => entry.area));
  const childrenOf = new Map<string | null, DeclaredArea[]>();
  for (const entry of entries) {
    const parent = ancestorsOf(index, entry.area)[0] ?? null;
    const under = parent !== null && declared.has(parent) ? parent : null;
    childrenOf.set(under, [...(childrenOf.get(under) ?? []), entry]);
  }
  const withFeatures = index.format !== 'central';
  const lines: string[] = [];
  const listed = new Set<string>();
  const visit = (entry: DeclaredArea, depth: number): void => {
    if (listed.has(entry.area)) return;
    listed.add(entry.area);
    lines.push(listLine(entry, depth, withFeatures));
    for (const child of childrenOf.get(entry.area) ?? []) visit(child, depth + 1);
  };
  for (const root of childrenOf.get(null) ?? []) visit(root, 0);
  for (const entry of entries) visit(entry, 0);
  return lines;
}

// One physical line each, so the indentation stays the tree: a folded YAML
// purpose keeps its trailing newline, and a line break would start the rest
// of the entry at the left margin. A functional area with no folder of its own
// prints no folder at all: the indentation already says what it belongs to.
function listLine(entry: DeclaredArea, depth: number, withFeatures: boolean): string {
  const indent = '  '.repeat(depth);
  const mark = entry.crossCutting ? ' [cross-cutting]' : '';
  const name = collapseWhitespace(entry.name);
  if (depth >= NAME_ONLY_FROM_DEPTH) return `${indent}- \`${entry.area}\` — ${name}${mark}`;
  const purpose = collapseWhitespace(entry.purpose);
  const features = withFeatures ? entry.features.map((feature) => collapseWhitespace(feature)) : [];
  if (entry.dirs.length === 0 && entry.files.length === 0) {
    const listed = features.length > 0 ? ` (features: ${features.join('; ')})` : '';
    return `${indent}- \`${entry.area}\` — ${name}: ${purpose}${listed}${mark}`;
  }
  const line = areaLine({ ...entry, name, purpose, features });
  return `${indent}${line}${mark}`;
}

// How the map is authored, in the format it is in.
const CENTRAL_INTRO = [
  'This repository defines its functional areas in one central list,',
  "`_rogo/functional-area-list.yaml`; a folder's `_rogo/policy.yaml` only points at ids. A",
  'functional area governs the folders named here and everything under them, and covers its',
  "descendants' folders too; one with no folder of its own covers its nearest ancestor's. The",
  'id is what a component, a classification or a proposal cites.',
];
const FOLDERS_INTRO = [
  'This repository declares its functional areas in `_rogo/policy.yaml` files, one per',
  'folder. An area governs the folder named here and everything under it; the id is what',
  'a component, a classification or a proposal cites.',
];

const PLACE_UNMAPPED =
  'Place every component in `["unmapped"]`, or list the functional area it needs as a new one in `functionalAreas` (status: `new`) and place the component there.';

// The `## Functional areas` section of a brief, or null when the repository
// has no map at all — an agent told "there are no areas" would be tempted to
// invent some, and the gate skips every area rule for an unmapped repository.
// A map that declares no areas is different: the gate DOES run there, and
// only `unmapped` (or a proposal) passes it, so the section says exactly that.
export function renderAreaMapSection(brief: AreaMapBrief): string | null {
  if (!brief.hasMap) return null;
  if (brief.areas.length === 0) return renderEmptyMapSection(brief);
  const lines = brief.areas.map((entry) => {
    const floors = [
      entry.rigor === null ? null : `rigor ${entry.rigor}`,
      entry.sensitivity === 'normal' ? null : `sensitivity ${entry.sensitivity}`,
      entry.parent === null ? null : `parent \`${entry.parent}\``,
      entry.crossCutting ? 'cross-cutting' : null,
    ].filter((part): part is string => part !== null);
    return floors.length === 0 ? areaLine(entry) : `${areaLine(entry)} [${floors.join(', ')}]`;
  });
  const parts = [
    '## Functional areas (the code map)',
    '',
    ...(brief.format === 'central' ? CENTRAL_INTRO : FOLDERS_INTRO),
    '',
    ...lines,
  ];
  if (brief.unclaimedNearChange.length > 0) {
    parts.push(
      '',
      'Folders near this change that NO area governs (code landing there is unclaimed):',
      ...brief.unclaimedNearChange.map((dir) => `- \`${dir}/\``),
    );
  }
  if (brief.warnings.length > 0) {
    parts.push(
      '',
      'The map compiler reported these problems with the map as it stands:',
      ...brief.warnings.map((warning) => `- ${warning}`),
    );
  }
  return parts.join('\n');
}

function renderEmptyMapSection(brief: AreaMapBrief): string {
  const parts = ['## Functional areas (the code map)', '', ...emptyMapLines(brief)];
  if (brief.warnings.length > 0) {
    parts.push(
      '',
      'The map compiler reported these problems with the map as it stands:',
      ...brief.warnings.map((warning) => `- ${warning}`),
    );
  }
  return parts.join('\n');
}

// What an empty map says, by its format. The central list IS the map: say what is wrong with it.
// The old format points at the central list as the map to add. A map that could not be read knows
// nothing, and says only that.
function emptyMapLines(brief: AreaMapBrief): string[] {
  if (brief.format === 'central') {
    return [
      brief.invalid === true
        ? "This repository's central list of functional areas, `_rogo/functional-area-list.yaml`, defines NO usable functional areas: the code map is invalid as it stands (the problems are listed below). There are no functional area ids to cite."
        : "This repository's central list of functional areas, `_rogo/functional-area-list.yaml`, is empty: it defines NO functional areas yet. There are no functional area ids to cite.",
      PLACE_UNMAPPED,
    ];
  }
  if (brief.format === 'unreadable') {
    return [
      "The repository's map could not be read: no functional area id is known, so there are none to cite.",
    ];
  }
  return [
    'This repository has a code map (`_rogo/policy.yaml` files) that declares NO areas yet:',
    'no policy file carries a `functionalArea`. There are no area ids to cite. Any other list',
    'of areas in the repository (an older `functional-areas.yaml`, a doc) is not the map',
    '(`_rogo/functional-area-list.yaml`, if added, would be the map) and its ids are not',
    'valid here. Place every component in `["unmapped"]`, or list the',
    'area it needs as a new one in `functionalAreas` (status: `new`) and place the component there.',
  ];
}
