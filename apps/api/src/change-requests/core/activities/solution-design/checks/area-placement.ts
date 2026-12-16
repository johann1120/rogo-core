// `architect.area-placement` — where a high-level design lands in the code map, and how it keeps
// the CR functional area list (design-levels-adoption 1.3: moved behind the check registry from
// the architect's gate, rules 13 and 15, unchanged). Both halves of rule 13 — the proposal on its
// own terms and the placement of every component — and the list's rules: every declared
// functional area a component names is listed, no new code stays `unmapped` on a mapped
// repository, and nothing on the incoming list is left behind unsaid.
//
// The findings are the architect's gate's, rendered there (`renderDesignGateFinding`); the
// check only says what it found. Pure: everything is in the context `buildGateContext` built.

import type {
  AreaDefinition,
  CompiledAreaIndex,
  CrFunctionalAreaEntry,
  Rigor,
  Sensitivity,
} from '@rogo/api-schemas';
import {
  designAreaChanges,
  MAP_FOLDER_FIELDS,
  RIGOR_ORDER,
  SENSITIVITY_ORDER,
} from '@rogo/api-schemas';
import { isUnder, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import {
  ROGO_DIR,
  SKIP_DIRS,
} from '../../../../../governance/core/code-map-driven-governance/area-map.js';
import { definitionsOf } from '../../../../../governance/core/code-map-driven-governance/hierarchy.js';
import {
  declaredAreas,
  knownAreaIds,
} from '../../../../../governance/core/code-map-driven-governance/labels.js';
import { areaPlacementFinding } from '../../../doer-reviewer/area-placement.js';
import type { Check, CheckResult } from '../../../doer-reviewer/check.js';
import { flag, itemsOf } from '../../../doer-reviewer/check.js';
import { toMapProposal } from '../../../domain/functional-area-list.js';
import type { MapProposalAdd, MapProposalAmend, SubmitDesignInput } from '../schema.js';
import { UNMAPPED_AREA } from '../schema.js';

// The CR's functional area list as it stands before this submit (15-functional-domain-gates).
export interface IncomingFunctionalAreaList {
  gated: boolean;
  entries: CrFunctionalAreaEntry[];
}

// What the check reads of a high-level design.
export type AreaPlacementDelivery = Pick<
  SubmitDesignInput,
  'components' | 'functionalAreas' | 'mapProposal' | 'droppedFunctionalAreas'
>;

// What it reads them against: the repository's compiled code map and the incoming list
// (`DesignGateContext`'s fields of the same names).
export interface AreaPlacementContext {
  areaIndex: CompiledAreaIndex;
  incomingList?: IncomingFunctionalAreaList | null | undefined;
}

export type AreaPlacementFinding =
  // Rule 13 — the code map (architect-grooms-the-code-map Phase 2).
  | { rule: 'map_proposal_duplicate'; ids: string[] }
  | { rule: 'map_proposal_collides'; ids: string[] }
  | { rule: 'map_proposal_old_format'; entries: string[] }
  | { rule: 'map_proposal_features'; ids: string[] }
  | { rule: 'map_proposal_dir_invalid'; entries: string[] }
  // `central`: the repository keeps a central list, where "governed" means a
  // policy there names an id — not merely that a policy file is there.
  | { rule: 'map_proposal_dir_governed'; entries: string[]; central: boolean }
  | { rule: 'map_proposal_folder_fields'; entries: string[] }
  | { rule: 'map_proposal_parent_unknown'; entries: string[]; known: string[] }
  | { rule: 'map_amend_unknown'; ids: string[]; known: string[] }
  | { rule: 'map_proposal_parent_cycle'; entries: string[] }
  | { rule: 'map_amend_lowers_floor'; entries: string[] }
  | { rule: 'area_missing'; components: string[] }
  | { rule: 'area_unknown'; entries: string[]; known: string[] }
  | { rule: 'map_proposal_unused'; ids: string[] }
  // The CR functional area list (15-functional-domain-gates).
  | { rule: 'component_functional_area_unlisted'; entries: string[] }
  | { rule: 'functional_area_unmapped_left'; entries: string[] }
  | { rule: 'functional_area_dropped_silently'; ids: string[] };

type Rule = (
  payload: AreaPlacementDelivery,
  ctx: AreaPlacementContext,
) => AreaPlacementFinding | null;

// ── 13. the code map (architect-grooms-the-code-map Phase 2) ───────────────
// Two halves. The PROPOSAL must be coherent on its own terms and in the
// repository's format — an id nobody already declares, a folder the compiler
// would actually walk and no functional area already owns, folder fields only
// where there is a folder, a parent that exists or is proposed here and no
// loop through it, an amendment to a functional area that exists and never
// lowers a floor — and that half runs whether or not the repository has a
// map, because it is about the proposal. The PLACEMENT half — every component
// names a functional area that is declared (at any depth, a former id
// included), proposed here, or `unmapped` — runs only when the repository
// HAS a map: a repo without one is not forced into one by a design (the
// intake gate's precedent). A proposed functional area nobody lands in is
// refused either way: a speculative one is the cheapest way to grow a map
// nobody maintains.
//
// The format decides where a proposal is written (`promote-map.ts`): with a
// central list `_rogo/functional-area-list.yaml`, the definition goes on the
// list and a named folder gets a policy that points at it, so a functional
// area may have no folder at all; with none (the older format, or no map
// yet), the definition goes into its folder's own policy, so an addition
// names its folder and an amendment patches the defining one.
//
// Since the CR functional area list (15-functional-domain-gates) the proposal is the list's `new`
// and `amend` entries (`toMapProposal`); a design from before it still carries `mapProposal`,
// judged as ever. A list's new entry may leave its folder to the detailed design, so the older
// format's "an addition names its dir" is not asked of it; and on a repository with no map the
// writer starts a central list (Open decision 3 as amended), so the list's entries are judged as
// a central list's.
const codeMapRule: Rule = (payload, ctx) => {
  const known = knownAreaIds(ctx.areaIndex);
  const list = payload.functionalAreas;
  const proposals =
    list === undefined
      ? payload.mapProposal
      : list.flatMap((entry) => {
          const proposal = toMapProposal(entry);
          return proposal === null ? [] : [proposal];
        });
  const view: ProposalView = {
    adds: proposals.filter((entry): entry is MapProposalAdd => entry.kind === 'add'),
    amends: proposals.filter((entry): entry is MapProposalAmend => entry.kind === 'amend'),
    index: ctx.areaIndex,
    central:
      ctx.areaIndex.format === 'central' || (list !== undefined && ctx.areaIndex.format === 'none'),
    fromList: list !== undefined,
    known: known ?? [],
    definitions: new Map(definitionsOf(ctx.areaIndex).map((entry) => [entry.id, entry])),
  };
  return (
    proposalShape(view) ??
    placement(payload, known) ??
    (list === undefined
      ? unusedProposals(payload, view.adds)
      : unusedListEntries(payload, list, known !== undefined))
  );
};

interface ProposalView {
  adds: MapProposalAdd[];
  amends: MapProposalAmend[];
  index: CompiledAreaIndex;
  // The repository keeps its definitions on a central list (or will: the list's writer starts one
  // on a repository with no map).
  central: boolean;
  // The proposals are a functional area list's entries, not a `mapProposal`.
  fromList: boolean;
  // Every id a component may name: the definitions' and their former ids.
  known: string[];
  // The functional areas as defined now, by id — former ids not among them.
  definitions: ReadonlyMap<string, AreaDefinition>;
}

function proposalShape(view: ProposalView): AreaPlacementFinding | null {
  return (
    proposalIds(view) ??
    proposalFormat(view) ??
    proposalFolders(view) ??
    proposalTree(view) ??
    loweredFloors(view)
  );
}

function proposalIds({ adds, known }: ProposalView): AreaPlacementFinding | null {
  const ids = adds.map((entry) => entry.functionalArea);
  const duplicates = [...new Set(ids.filter((id, at) => ids.indexOf(id) !== at))];
  if (duplicates.length > 0) return { rule: 'map_proposal_duplicate', ids: duplicates };

  const knownSet = new Set(known);
  const collides = ids.filter((id) => knownSet.has(id) || id === UNMAPPED_AREA);
  return collides.length > 0 ? { rule: 'map_proposal_collides', ids: collides } : null;
}

// What the repository's format has no place for: in the older format a
// folderless addition (its definition lives in its folder) or an amendment
// naming a folder (it patches the defining one); with a central list,
// features (the list has none — level-3 functional areas replace them).
function proposalFormat({
  adds,
  amends,
  central,
  fromList,
}: ProposalView): AreaPlacementFinding | null {
  if (!central) {
    const entries = [
      // A list's new entry may leave its folder to the detailed design
      // (`new_functional_area_unplaced` there).
      ...adds
        .filter((entry) => entry.dir === undefined && !fromList)
        .map((entry) => `add ${entry.functionalArea}: no dir`),
      ...amends
        .filter((entry) => entry.dir !== undefined)
        .map((entry) => `amend ${entry.functionalArea}: dir ${String(entry.dir)}`),
    ];
    return entries.length > 0 ? { rule: 'map_proposal_old_format', entries } : null;
  }
  const ids = [
    ...adds.filter((entry) => entry.features.length > 0),
    ...amends.filter((entry) => (entry.changes.features ?? []).length > 0),
  ].map((entry) => entry.functionalArea);
  return ids.length > 0 ? { rule: 'map_proposal_features', ids: [...new Set(ids)] } : null;
}

function proposalFolders(view: ProposalView): AreaPlacementFinding | null {
  const named = [...view.adds, ...view.amends].flatMap((entry) =>
    entry.dir === undefined ? [] : [{ id: entry.functionalArea, dir: entry.dir }],
  );
  const invalidDirs = named
    .filter((entry) => !isMappableDir(entry.dir))
    .map((entry) => `${entry.id} → ${entry.dir}`);
  if (invalidDirs.length > 0) return { rule: 'map_proposal_dir_invalid', entries: invalidDirs };

  // A folder the map already gives a functional area is governed: its code
  // is that one's, and changing that is an amendment. With a central list
  // that is a policy NAMING an id there (a policy with labels only takes the
  // new id); in the older format, any policy file there.
  const governed = governedDirs(view);
  // Every named folder is a repo path by now (`isMappableDir` above).
  const alreadyGoverned = view.adds
    .filter((entry) => {
      const dir = entry.dir === undefined ? null : normalizeRepoPath(entry.dir);
      return dir !== null && governed.has(dir);
    })
    .map((entry) => `${entry.functionalArea} → ${String(entry.dir)}`);
  if (alreadyGoverned.length > 0) {
    return { rule: 'map_proposal_dir_governed', entries: alreadyGoverned, central: view.central };
  }
  return folderFieldsWithoutFolder(view);
}

// The folder fields a proposal (or an amendment's changes) sets, in the
// schema's order.
function folderFieldNames(source: object): string[] {
  const set = new Set(
    Object.entries(source)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key),
  );
  return MAP_FOLDER_FIELDS.filter((field) => set.has(field));
}

function governedDirs({ central, definitions, index }: ProposalView): Set<string> {
  if (!central) return new Set(index.areas.map((entry) => entry.dir));
  return new Set([...definitions.values()].flatMap((definition) => definition.dirs));
}

// With a central list, process labels and `coversSubfolders` go into a
// folder's policy, so they need one: the proposal's `dir`, or — for an
// amendment — the functional area's only folder. (In the older format an
// addition always has its folder and an amendment its defining one.)
function folderFieldsWithoutFolder(view: ProposalView): AreaPlacementFinding | null {
  if (!view.central) return null;
  const folderless = [
    ...view.adds.filter((entry) => entry.dir === undefined),
    ...view.amends.filter((entry) => {
      const definition = view.definitions.get(entry.functionalArea);
      return entry.dir === undefined && definition !== undefined && definition.dirs.length !== 1;
    }),
  ];
  const entries = folderless
    .map((entry) => ({
      id: entry.functionalArea,
      fields: folderFieldNames(entry.kind === 'add' ? entry : entry.changes),
    }))
    .filter((entry) => entry.fields.length > 0)
    .map((entry) => `${entry.id}: ${entry.fields.join(', ')}`);
  return entries.length > 0 ? { rule: 'map_proposal_folder_fields', entries } : null;
}

// The hierarchy after the proposals: every parent defined now or proposed
// here (a former id is not one — the list names current ids), an amendment
// only to a functional area defined now, and no loop.
function proposalTree(view: ProposalView): AreaPlacementFinding | null {
  const current = [...view.definitions.keys()];
  const parents = new Set([...current, ...view.adds.map((entry) => entry.functionalArea)]);
  const badParents = [
    ...view.adds.map((entry) => ({ id: entry.functionalArea, parent: entry.parent })),
    ...view.amends.map((entry) => ({ id: entry.functionalArea, parent: entry.changes.parent })),
  ]
    .filter(
      (entry) => entry.parent != null && (!parents.has(entry.parent) || entry.parent === entry.id),
    )
    .map((entry) => `${entry.id} → ${String(entry.parent)}`);
  if (badParents.length > 0) {
    return { rule: 'map_proposal_parent_unknown', entries: badParents, known: [...parents] };
  }

  const unknownAmends = view.amends
    .map((entry) => entry.functionalArea)
    .filter((id) => !view.definitions.has(id));
  if (unknownAmends.length > 0) {
    return { rule: 'map_amend_unknown', ids: [...new Set(unknownAmends)], known: current };
  }
  const loops = parentLoops(view);
  return loops.length > 0 ? { rule: 'map_proposal_parent_cycle', entries: loops } : null;
}

// Each loop the proposed parents would close, as `a → b → a`, once. The map
// as compiled has none (the compiler breaks them), so any loop is a
// proposal's.
function parentLoops(view: ProposalView): string[] {
  const parentOf = new Map(
    [...view.definitions.values()].map((definition) => [definition.id, definition.parent]),
  );
  for (const add of view.adds) parentOf.set(add.functionalArea, add.parent ?? null);
  for (const amend of view.amends) {
    if (amend.changes.parent !== undefined)
      parentOf.set(amend.functionalArea, amend.changes.parent);
  }
  const loops: string[] = [];
  const reported = new Set<string>();
  for (const start of parentOf.keys()) {
    const walk = [start];
    let cursor = parentOf.get(start) ?? null;
    while (cursor !== null && !walk.includes(cursor)) {
      walk.push(cursor);
      cursor = parentOf.get(cursor) ?? null;
    }
    if (cursor !== start || reported.has(start)) continue;
    for (const id of walk) reported.add(id);
    loops.push([...walk, start].join(' → '));
  }
  return loops;
}

// A FLOOR may only get stricter: the compiler records a lowering as an error
// and keeps the inherited value, so a design that proposed one would be
// approved and then silently not applied. Refuse it here, where it can be
// fixed. Compared against the folder the amendment's labels land on: the
// defining folder in the older format; with a central list, the folder named
// or the functional area's only one — as its files are governed now.
function loweredFloors(view: ProposalView): AreaPlacementFinding | null {
  const entries: string[] = [];
  for (const amend of view.amends) {
    const floor = currentFloor(view, amend);
    if (floor === null) continue;
    const { rigor, sensitivity } = amend.changes;
    if (
      rigor !== undefined &&
      floor.rigor !== null &&
      RIGOR_ORDER.indexOf(rigor) < RIGOR_ORDER.indexOf(floor.rigor)
    ) {
      entries.push(`${amend.functionalArea}: rigor ${floor.rigor} → ${rigor}`);
    }
    if (
      sensitivity !== undefined &&
      SENSITIVITY_ORDER.indexOf(sensitivity) < SENSITIVITY_ORDER.indexOf(floor.sensitivity)
    ) {
      entries.push(`${amend.functionalArea}: sensitivity ${floor.sensitivity} → ${sensitivity}`);
    }
  }
  return entries.length === 0 ? null : { rule: 'map_amend_lowers_floor', entries };
}

interface Floor {
  rigor: Rigor | null;
  sensitivity: Sensitivity;
}

function currentFloor(view: ProposalView, amend: MapProposalAmend): Floor | null {
  if (!view.central) {
    return declaredAreas(view.index).find((entry) => entry.area === amend.functionalArea) ?? null;
  }
  const dir = amend.dir ?? onlyFolder(view.definitions.get(amend.functionalArea)?.dirs ?? []);
  const repoDir = dir === undefined ? null : normalizeRepoPath(dir);
  return repoDir === null ? null : floorAt(view.index, repoDir);
}

function onlyFolder(dirs: readonly string[]): string | undefined {
  return dirs.length === 1 ? dirs[0] : undefined;
}

// The floors the files directly in `dir` answer to: its own policy's, or the
// nearest policy's above it. Null when no policy governs it.
function floorAt(index: CompiledAreaIndex, dir: string): Floor | null {
  let best: CompiledAreaIndex['areas'][number] | null = null;
  for (const entry of index.areas) {
    if (isUnder(dir, entry.dir) && (best === null || entry.dir.length > best.dir.length)) {
      best = entry;
    }
  }
  return best;
}

// The placement half: the area-placement service's rule over the components, the areas this
// design creates (its list's new entries, else its `mapProposal` additions) accepted beside the
// map's and `unmapped`. Nothing to place on a repository with no map (`known` undefined).
function placement(
  payload: AreaPlacementDelivery,
  known: string[] | undefined,
): AreaPlacementFinding | null {
  return areaPlacementFinding<AreaPlacementFinding>(
    {
      lines: payload.components.map((component) => ({
        label: component.name,
        areas: component.areas,
      })),
      known,
      created: designAreaChanges(payload).created,
    },
    {
      missing: (components) => ({ rule: 'area_missing', components }),
      unknown: (entries, accepted) => ({ rule: 'area_unknown', entries, known: accepted }),
    },
  );
}

// Padding (15): every entry of the list a component lands in, or one that says why it is listed
// anyway (`unusedReason`). A new or amended entry always; an existing one only when the repository
// has a map — with none, no component names an area (`unmapped` is the one id it has).
function unusedListEntries(
  payload: AreaPlacementDelivery,
  list: readonly CrFunctionalAreaEntry[],
  hasMap: boolean,
): AreaPlacementFinding | null {
  const placed = new Set(payload.components.flatMap((component) => component.areas ?? []));
  const unused = list
    .filter((entry) => entry.unusedReason === undefined)
    .filter((entry) => entry.status !== 'existing' || hasMap)
    .map((entry) => entry.functionalAreaId)
    .filter((id) => !placed.has(id));
  return unused.length === 0 ? null : { rule: 'map_proposal_unused', ids: unused };
}

function unusedProposals(
  payload: AreaPlacementDelivery,
  adds: MapProposalAdd[],
): AreaPlacementFinding | null {
  const placed = new Set(payload.components.flatMap((component) => component.areas ?? []));
  const unused = adds.map((entry) => entry.functionalArea).filter((id) => !placed.has(id));
  return unused.length === 0 ? null : { rule: 'map_proposal_unused', ids: unused };
}

// A folder the compiler would walk into: a repo path (`normalizeRepoPath`, the form the compiler
// records a policy folder's `dir` in; `.` is the repository root), no `:` anywhere (a drive or a
// name no folder policy uses), not under a skipped directory, and not itself a `_rogo` folder.
function isMappableDir(dir: string): boolean {
  const normalized = normalizeRepoPath(dir);
  if (normalized === null || normalized.includes(':')) return false;
  const segments = normalized === '' ? [] : normalized.split('/');
  return segments.every((segment) => segment !== ROGO_DIR && !SKIP_DIRS.has(segment));
}

// ── 15. the CR functional area list (15-functional-domain-gates) ───────────
// Only for a CR with a list (gated: intake wrote revision 1). The design completes the incoming
// list, never leaves part of it behind unsaid, names every declared functional area a component
// lands in, and — where the repository has a map — puts no new code on `unmapped`.
function gatedList(
  payload: AreaPlacementDelivery,
  ctx: AreaPlacementContext,
): { incoming: IncomingFunctionalAreaList; list: CrFunctionalAreaEntry[] } | null {
  const incoming = ctx.incomingList;
  if (incoming?.gated !== true) return null;
  return { incoming, list: payload.functionalAreas ?? [] };
}

const componentListedRule: Rule = (payload, ctx) => {
  const gated = gatedList(payload, ctx);
  const known = knownAreaIds(ctx.areaIndex);
  if (gated === null || known === undefined) return null;
  const listed = new Set(gated.list.map((entry) => entry.functionalAreaId));
  const declared = new Set(known);
  const entries = payload.components.flatMap((component) => {
    const off = (component.areas ?? []).filter((id) => declared.has(id) && !listed.has(id));
    return off.length === 0 ? [] : [`${component.name} → ${off.join(', ')}`];
  });
  return entries.length === 0 ? null : { rule: 'component_functional_area_unlisted', entries };
};

// A NEW component on `unmapped` is refused: new code gets a home. Existing code the map leaves
// unclaimed on purpose (a root README, wiring) may stay `unmapped` when the change only modifies
// or removes it — the detailed design's `new_file_unmapped` draws the same line per file, and the
// phase commit covers an unclaimed file only by an `unmapped` entry on the list. So the list's
// `unmapped` entry is refused only when no such component needs it.
const unmappedLeftRule: Rule = (payload, ctx) => {
  const gated = gatedList(payload, ctx);
  if (gated === null || knownAreaIds(ctx.areaIndex) === undefined) return null;
  const unmapped = payload.components.filter((component) =>
    (component.areas ?? []).includes(UNMAPPED_AREA),
  );
  const existingUnmapped = unmapped.some((component) => component.change !== 'new');
  const entries = [
    ...(!existingUnmapped && gated.list.some((entry) => entry.functionalAreaId === UNMAPPED_AREA)
      ? ['the functional area list']
      : []),
    ...unmapped
      .filter((component) => component.change === 'new')
      .map((component) => component.name),
  ];
  return entries.length === 0 ? null : { rule: 'functional_area_unmapped_left', entries };
};

const droppedSilentlyRule: Rule = (payload, ctx) => {
  const gated = gatedList(payload, ctx);
  if (gated === null) return null;
  const silent = droppedSilently(
    gated.incoming.entries,
    gated.list,
    payload.droppedFunctionalAreas,
  );
  return silent.length === 0 ? null : { rule: 'functional_area_dropped_silently', ids: silent };
};

/**
 * The ids of the incoming list neither on the new list nor dropped with a reason — shared by the
 * high-level and the detailed design's gates.
 */
export function droppedSilently(
  incoming: readonly CrFunctionalAreaEntry[],
  list: readonly CrFunctionalAreaEntry[],
  dropped: readonly { functionalAreaId: string }[],
): string[] {
  const kept = new Set([
    ...list.map((entry) => entry.functionalAreaId),
    ...dropped.map((entry) => entry.functionalAreaId),
  ]);
  return incoming.map((entry) => entry.functionalAreaId).filter((id) => !kept.has(id));
}

// ── the check ───────────────────────────────────────────────────────────────

const RULES: readonly Rule[] = [
  codeMapRule,
  componentListedRule,
  unmappedLeftRule,
  droppedSilentlyRule,
];

export const architectAreaPlacementCheck: Check<
  AreaPlacementDelivery,
  AreaPlacementContext,
  AreaPlacementFinding
> = {
  id: 'architect.area-placement',
  describe:
    'every component lands in a functional area the code map declares or this design proposes, the proposal fits the map, and the CR functional area list is kept',
  mode: 'blocking',
  run: (delivery, context) => resultOf(delivery, context),
};

function resultOf(
  delivery: AreaPlacementDelivery,
  context: AreaPlacementContext,
): CheckResult<AreaPlacementFinding> {
  const findings = RULES.map((rule) => rule(delivery, context)).filter(
    (finding): finding is AreaPlacementFinding => finding !== null,
  );
  const flagged = new Map<string, string[]>();
  for (const finding of findings) {
    flag(flagged, componentsNamedBy(finding, delivery), finding.rule);
  }
  return {
    checkId: architectAreaPlacementCheck.id,
    findings,
    items: itemsOf(
      'part',
      delivery.components.map((component) => componentPart(component.name)),
      flagged,
    ),
  };
}

// A component as a part of the delivery.
function componentPart(name: string): string {
  return `component ${name}`;
}

// The components a finding names — those whose placement it is about; the rest of a finding is
// the proposal's or the list's, not a component's.
function componentsNamedBy(
  finding: AreaPlacementFinding,
  delivery: AreaPlacementDelivery,
): string[] {
  const names = new Set(delivery.components.map((component) => component.name));
  switch (finding.rule) {
    case 'area_missing': {
      return finding.components.map((name) => componentPart(name));
    }
    case 'area_unknown':
    case 'component_functional_area_unlisted':
    case 'functional_area_unmapped_left': {
      return finding.entries
        .map((entry) => entry.split(' → ')[0] ?? entry)
        .filter((name) => names.has(name))
        .map((name) => componentPart(name));
    }
    default: {
      return [];
    }
  }
}
