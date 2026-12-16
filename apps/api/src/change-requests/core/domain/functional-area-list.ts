// The change request's functional area list (_plans/mvp-rework/15-functional-domain-gates.md):
// the one writer every path calls, the reader every consumer of a CR's areas goes through, the
// map files a new or amended entry needs, and the `assessment/areas.md` renderer.
//
// The list replaces two things: the intake's `areas` as the CR's classification (still read for a
// CR from before 15, which has no list), and the high-level design's `mapProposal` as the place a
// new functional area is named.

import {
  type CodeMapFormat,
  type CrFunctionalAreaEntry,
  type CrFunctionalAreaNew,
  crFunctionalAreaListSchema,
  type DroppedFunctionalArea,
  type FunctionalAreaListChanges,
  type FunctionalAreaListRevision,
  type FunctionalAreaRevisedBy,
  type MapProposal,
  projectFunctionalAreas,
} from '@rogo/api-schemas';
import { isRecord, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import {
  type CurrentFunctionalAreaList,
  findFunctionalAreaListStore,
  type IFunctionalAreaListStore,
} from '../ports/FunctionalAreaListStore.port.js';

import { areasFromPriorOutputs, type CrAreas } from './cr-areas.js';

export const UNMAPPED_FUNCTIONAL_AREA = 'unmapped';
// The central list, at the repository root (`area-map.ts` FUNCTIONAL_AREA_LIST_PATH), spelled
// here so this module stays out of governance's compile code.
export const CENTRAL_LIST_PATH = '_rogo/functional-area-list.yaml';
// Where the list document lives, under the CR's documents folder: the intake's `areas.md`, which
// every stage that revises the list re-renders.
export const FUNCTIONAL_AREA_LIST_DOC = 'assessment/areas.md';

// ── the writer ─────────────────────────────────────────────────────────────

export interface ReviseInput {
  changeRequestId: string;
  entries: readonly CrFunctionalAreaEntry[];
  dropped?: readonly DroppedFunctionalArea[];
  revisedBy: FunctionalAreaRevisedBy;
  actor?: string | null;
  activityRecordId?: string | null;
}

/**
 * The ONE writer of a CR's list: parsed (ids unique, a primary, `unmapped` only as existing)
 * before the store sees it, then one revision and the projection in one transaction.
 */
export async function reviseFunctionalAreaList(
  store: IFunctionalAreaListStore,
  input: ReviseInput,
): Promise<FunctionalAreaListRevision> {
  const entries = crFunctionalAreaListSchema.parse(input.entries);
  return store.revise({
    changeRequestId: input.changeRequestId,
    entries,
    dropped: input.dropped ?? [],
    revisedBy: input.revisedBy,
    actor: input.actor ?? null,
    activityRecordId: input.activityRecordId ?? null,
  });
}

/** What changed from one revision to the next: ids added, dropped, and entries changed. */
export function diffFunctionalAreaLists(
  before: readonly CrFunctionalAreaEntry[],
  after: readonly CrFunctionalAreaEntry[],
): FunctionalAreaListChanges {
  const byId = new Map(before.map((entry) => [entry.functionalAreaId, entry]));
  const afterIds = new Set(after.map((entry) => entry.functionalAreaId));
  const added: string[] = [];
  const changed: string[] = [];
  for (const entry of after) {
    const previous = byId.get(entry.functionalAreaId);
    if (previous === undefined) added.push(entry.functionalAreaId);
    else if (stableJson(previous) !== stableJson(entry)) changed.push(entry.functionalAreaId);
  }
  const dropped = before.map((entry) => entry.functionalAreaId).filter((id) => !afterIds.has(id));
  return { added, dropped, changed };
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner !== null && typeof inner === 'object' && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner as Record<string, unknown>).toSorted(([a], [b]) =>
            a.localeCompare(b),
          ),
        )
      : inner,
  );
}

/**
 * The CR row's metadata patch a revision writes: the projection under `areas`, and for a
 * person's edit who made it and when (the edit surface shows it).
 */
export function projectionPatch(
  entries: readonly CrFunctionalAreaEntry[],
  revisedBy: FunctionalAreaRevisedBy,
  actor: string | null,
  at: Date,
): Record<string, unknown> {
  return {
    areas: projectFunctionalAreas(entries),
    ...(revisedBy === 'person' && {
      areasEditedBy: actor ?? 'operator',
      areasEditedAt: at.toISOString(),
    }),
  };
}

/**
 * A `new` or `amend` entry as the map writer's proposal (`promote-map.ts`); null for an
 * `existing` one. The one conversion, so promotion of a pre-15 design and the coder's
 * `write_functional_area` write through the same writer.
 */
export function toMapProposal(entry: CrFunctionalAreaEntry): MapProposal | null {
  if (entry.status === 'existing') return null;
  if (entry.status === 'new') {
    return {
      kind: 'add',
      functionalArea: entry.functionalAreaId,
      name: entry.name,
      purpose: entry.purpose,
      features: [],
      crossCutting: entry.crossCutting,
      reason: entry.reason.slice(0, 500),
      ...(entry.parent !== undefined && { parent: entry.parent }),
      ...(entry.dir !== undefined && { dir: entry.dir }),
      ...folderFields(entry),
    };
  }
  return {
    kind: 'amend',
    functionalArea: entry.functionalAreaId,
    changes: Object.fromEntries(
      Object.entries(entry.changes).filter(([, value]) => value !== undefined),
    ),
    reason: entry.reason.slice(0, 500),
    ...(entry.dir !== undefined && { dir: entry.dir }),
  };
}

function folderFields(entry: CrFunctionalAreaNew): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of [
    'coversSubfolders',
    'sensitivity',
    'rigor',
    'maturity',
    'contractSurface',
    'risk',
  ] as const) {
    // eslint-disable-next-line security/detect-object-injection -- key is from the literal tuple above
    const value = entry[key];
    // eslint-disable-next-line security/detect-object-injection -- same literal tuple
    if (value !== undefined) out[key] = value;
  }
  return out;
}

// ── readers ────────────────────────────────────────────────────────────────

/** The CR's current list, or null — no list, or no store wired (the pre-15 path). */
export async function currentFunctionalAreaList(
  changeRequestId: string,
): Promise<CurrentFunctionalAreaList | null> {
  const store = findFunctionalAreaListStore();
  if (store === null) return null;
  return store.current(changeRequestId);
}

/**
 * The CR's areas as every reader takes them (read scope, documents, decision memory, the rigor
 * floor, `AgentContext.areas`): the list's first primary and the rest, when the CR has a list;
 * else the intake's classification (`areasFromPriorOutputs`), unchanged for a pre-15 CR.
 */
export function crFunctionalAreasOf(
  list: Pick<CurrentFunctionalAreaList, 'entries'> | null,
  priorOutputs: Record<string, Record<string, unknown>>,
): CrAreas | null {
  if (list === null || list.entries.length === 0) return areasFromPriorOutputs(priorOutputs);
  const primaries = list.entries
    .filter((entry) => entry.role === 'primary')
    .map((entry) => entry.functionalAreaId);
  const touched = list.entries
    .filter((entry) => entry.role === 'touched')
    .map((entry) => entry.functionalAreaId);
  const first = primaries[0];
  if (first === undefined) return null;
  return { primary: first, touched: [...primaries.slice(1), ...touched] };
}

// ── map files ──────────────────────────────────────────────────────────────

/**
 * The map files a `new` or `amend` entry is written to, by the repository's map format: on a
 * central list (and on a repository with no map, where the writer starts one — Open decision 3 as
 * amended) the list and, when it has a folder, the folder's pointer policy; on the older format
 * the folder's own policy. An `existing` entry needs none.
 */
export function listMapFiles(
  entry: CrFunctionalAreaEntry,
  format: CodeMapFormat,
  definingPolicy?: string,
): string[] {
  if (entry.status === 'existing') return [];
  const dir = entry.dir;
  const folder = dir === undefined ? [] : [policyPathOf(dir)];
  if (format === 'folders') {
    // An amendment with no folder patches the folder that defines it.
    if (entry.status === 'amend' && dir === undefined) {
      return definingPolicy === undefined ? [] : [definingPolicy];
    }
    return folder;
  }
  if (entry.status === 'amend' && !amendsDefinition(entry)) return folder;
  return [CENTRAL_LIST_PATH, ...folder];
}

function amendsDefinition(entry: Extract<CrFunctionalAreaEntry, { status: 'amend' }>): boolean {
  const { name, purpose, parent, crossCutting } = entry.changes;
  return [name, purpose, parent, crossCutting].some((value) => value !== undefined);
}

// `<dir>/_rogo/policy.yaml`, the root's `_rogo/policy.yaml`; a folder that is not a repo path
// (absolute, or using `..`) is kept as written.
export function policyPathOf(dir: string): string {
  const normalized = normalizeRepoPath(dir) ?? dir;
  return normalized === '' ? '_rogo/policy.yaml' : `${normalized}/_rogo/policy.yaml`;
}

// ── the intake's revision ──────────────────────────────────────────────────

interface IntakeAreaLike {
  area: string;
  role: 'primary' | 'touched';
  reason: string;
  status?: 'existing' | 'new' | undefined;
  name?: string | undefined;
  purpose?: string | undefined;
  parent?: string | undefined;
}

/**
 * The intake's areas as revision 1. An entry without `status` is `existing` (the gate demands
 * `status` of every new submission; a stored or restated one may predate it). A `new` entry is a
 * proposal (`proposed: true`) the high-level design keeps or drops; without a name or purpose it
 * cannot be one and is kept as existing for the design gate to judge.
 */
export function intakeFunctionalAreaList(
  areas: readonly IntakeAreaLike[],
): CrFunctionalAreaEntry[] {
  return areas.map((area) => {
    if (area.status === 'new' && area.name !== undefined && area.purpose !== undefined) {
      return {
        status: 'new',
        functionalAreaId: area.area,
        role: area.role,
        reason: area.reason,
        name: area.name,
        purpose: area.purpose,
        crossCutting: false,
        proposed: true,
        ...(area.parent !== undefined && { parent: area.parent }),
      };
    }
    return {
      status: 'existing',
      functionalAreaId: area.area,
      role: area.role,
      reason: area.reason,
    };
  });
}

// ── the document ───────────────────────────────────────────────────────────

const REVISED_BY_WORDS: Record<FunctionalAreaRevisedBy, string> = {
  cr_intake: 'intake',
  solution_architect: 'the high-level design',
  detailed_design: 'the detailed design',
  developer: 'the developer',
  person: 'a person',
};

type RenderedRevision = Pick<
  FunctionalAreaListRevision,
  'revision' | 'revisedBy' | 'actor' | 'entries' | 'dropped' | 'changes'
>;

/**
 * `assessment/areas.md`: the current list, one table per role with new and amended entries
 * marked, each new entry's definition, then each revision's adds and drops and who made them.
 */
export function renderFunctionalAreaList(revisions: readonly RenderedRevision[]): string {
  const current = revisions.at(-1);
  if (current === undefined) {
    return '# Functional areas\n\nNo functional area list was recorded.\n';
  }
  const parts = [
    '# Functional areas',
    '',
    `The functional areas this change request involves (revision ${String(current.revision)}, by ${REVISED_BY_WORDS[current.revisedBy]}). **new** is a functional area this change creates; **amend** one it changes.`,
    ...roleTables(current.entries),
    ...createdLines(current.entries),
    '',
    '## Revisions',
    '',
    ...revisions.flatMap((revision) => revisionLines(revision)),
  ];
  return `${parts.join('\n')}\n`;
}

function roleTables(entries: readonly CrFunctionalAreaEntry[]): string[] {
  return (['primary', 'touched'] as const).flatMap((role) => {
    const rows = entries.filter((entry) => entry.role === role);
    if (rows.length === 0) return [];
    return [
      '',
      `## ${role === 'primary' ? 'Primary' : 'Touched'}`,
      '',
      '| Functional area | Status | Reason |',
      '|---|---|---|',
      ...rows.map((entry) => {
        const status = entry.status === 'existing' ? 'existing' : `**${entry.status}**`;
        const unused = entry.unusedReason === undefined ? '' : ` (unused: ${entry.unusedReason})`;
        return `| \`${entry.functionalAreaId}\` | ${status} | ${cell(entry.reason + unused)} |`;
      }),
    ];
  });
}

function createdLines(entries: readonly CrFunctionalAreaEntry[]): string[] {
  const lines = entries.flatMap((entry) => {
    if (entry.status === 'existing') return [];
    if (entry.status === 'new') {
      const parent = entry.parent === undefined ? 'top-level' : `under \`${entry.parent}\``;
      const dir = entry.dir === undefined ? 'no folder yet' : `folder \`${entry.dir}\``;
      return [
        `- **${entry.functionalAreaId}** — ${entry.name}: ${entry.purpose} (${parent}, ${dir})`,
      ];
    }
    const fields = Object.entries(entry.changes)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    const dir = entry.dir === undefined ? '' : `; folder \`${entry.dir}\``;
    return [`- **${entry.functionalAreaId}** amended — ${fields.join(', ') || 'no field'}${dir}`];
  });
  return lines.length === 0 ? [] : ['', '## New and amended', '', ...lines];
}

function revisionLines(revision: RenderedRevision): string[] {
  const by =
    revision.revisedBy === 'person' && revision.actor !== null
      ? `${REVISED_BY_WORDS.person} (${revision.actor})`
      : REVISED_BY_WORDS[revision.revisedBy];
  const said = [
    revision.changes.added.length > 0 ? `added ${ids(revision.changes.added)}` : '',
    revision.changes.dropped.length > 0 ? `dropped ${ids(revision.changes.dropped)}` : '',
    revision.changes.changed.length > 0 ? `changed ${ids(revision.changes.changed)}` : '',
  ].filter((part) => part !== '');
  return [
    `- ${String(revision.revision)}. ${by}: ${said.length === 0 ? 'no change' : said.join('; ')}`,
    ...revision.dropped.map((drop) => `  - dropped \`${drop.functionalAreaId}\`: ${drop.reason}`),
  ];
}

function ids(values: readonly string[]): string {
  return values.map((id) => `\`${id}\``).join(', ');
}

function cell(text: string): string {
  return text.replaceAll('|', String.raw`\|`).replaceAll('\n', ' ');
}

export function declaredAreasOf(metadata: unknown): string[] {
  const raw = isRecord(metadata) ? metadata['areas'] : undefined;
  if (!Array.isArray(raw)) return [];
  const areas: string[] = [];
  for (const entry of raw as unknown[]) {
    const { area, role, status, parent } = isRecord(entry) ? entry : {};
    if (typeof area !== 'string' || area === '' || area === UNMAPPED_FUNCTIONAL_AREA) continue;
    if (role !== 'primary' && role !== 'touched') continue;
    const home = status === 'new' && typeof parent === 'string' && parent !== '' ? parent : area;
    if (!areas.includes(home)) areas.push(home);
  }
  return areas;
}
