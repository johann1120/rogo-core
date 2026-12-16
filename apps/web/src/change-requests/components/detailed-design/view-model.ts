// The detailed design as a reader takes it in at a glance (`DetailedDesign.tsx`): what it adds up
// to, how big it is, where it lands (the files by functional area, each area with the high-level
// parts it serves), what it changes at the edges (interfaces, stored data, settings and the
// rest), how each requirement will be shown, and what to watch. Read from a `detailed_design@1`
// payload; null for anything without files. The full narrative, citations and conformance stay
// on the step's Detail.

import { isRecord } from '@rogo/api-schemas/primitives';

export type DdFileStatus = 'new' | 'existing' | 'removed';

export interface DdFile {
  readonly path: string;
  readonly dir: string;
  readonly name: string;
  readonly status: DdFileStatus;
  // The first fact of what changes in it; null when it lists none.
  readonly does: string | null;
}

export interface DdArea {
  readonly title: string;
  readonly files: readonly DdFile[];
  // The high-level parts its files serve, by name where the high-level design names them.
  readonly parts: readonly string[];
}

export type DdTouchKind =
  | 'interface'
  | 'stored data'
  | 'migration'
  | 'setting'
  | 'env'
  | 'seed'
  | 'assignment'
  | 'dependency'
  | 'doc'
  | 'other';

export interface DdTouch {
  readonly kind: DdTouchKind;
  readonly name: string;
  readonly change: string | null;
}

export interface DdProof {
  readonly requirement: string;
  readonly method: string;
  readonly specs: number;
}

export interface DetailedDesignModel {
  readonly depth: string | null;
  // The first fact leads; the rest follow it.
  readonly lead: string | null;
  readonly more: readonly string[];
  readonly counts: { readonly new: number; readonly changed: number; readonly removed: number };
  readonly files: number;
  readonly areas: readonly DdArea[];
  readonly touches: readonly DdTouch[];
  readonly proof: readonly DdProof[];
  readonly watch: readonly string[];
  readonly openQuestions: number;
  readonly diagrams: readonly { readonly title: string; readonly mermaid: string }[];
}

export interface DetailedDesignOptions {
  // A functional area's name in the repository's code map; the id when absent.
  readonly areaLabel?: (id: string) => string;
  // A high-level component's name by its key (P1, P2, …); the key when absent or unknown.
  readonly partName?: (key: string) => string | null;
}

const UNMAPPED = 'unmapped';
const OUTSIDE = 'Outside the mapped areas';
const STATUSES: ReadonlySet<string> = new Set(['new', 'existing', 'removed']);
const ARTIFACT_KINDS: ReadonlySet<string> = new Set([
  'migration',
  'setting',
  'env',
  'seed',
  'assignment',
  'dependency',
  'doc',
]);

type Row = Readonly<Record<string, unknown>>;

function recs(value: unknown): readonly Row[] {
  return Array.isArray(value) ? value.filter((v): v is Row => isRecord(v)) : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function strs(value: unknown): readonly string[] {
  return Array.isArray(value)
    ? value.filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    : [];
}

function fileOf(row: Row): DdFile | null {
  const path = str(row['path']);
  if (path === '') return null;
  const cut = path.lastIndexOf('/');
  const status = str(row['status']);
  return {
    path,
    dir: cut === -1 ? '' : path.slice(0, cut + 1),
    name: cut === -1 ? path : path.slice(cut + 1),
    status: STATUSES.has(status) ? (status as DdFileStatus) : 'existing',
    does: strs(row['change'])[0] ?? null,
  };
}

interface AreaDraft {
  readonly files: DdFile[];
  readonly parts: Set<string>;
}

// The files by the area each lands in first — the picture counts each file once — biggest first.
function areasOf(rows: readonly Row[], options: DetailedDesignOptions): DdArea[] {
  const label = (id: string) => (id === UNMAPPED ? OUTSIDE : (options.areaLabel?.(id) ?? id));
  const part = (key: string) => options.partName?.(key) ?? key;
  const groups = new Map<string, AreaDraft>();
  for (const row of rows) {
    const file = fileOf(row);
    if (file === null) continue;
    const title = label(strs(row['areas'])[0] ?? UNMAPPED);
    const draft = groups.get(title) ?? { files: [], parts: new Set<string>() };
    draft.files.push(file);
    for (const key of strs(row['components'])) draft.parts.add(part(key));
    groups.set(title, draft);
  }
  return [...groups]
    .map(([title, d]) => ({ title, files: d.files, parts: [...d.parts] }))
    .toSorted((a, b) => b.files.length - a.files.length);
}

// An interface or stored-data change carries its change as one string; an artifact as facts.
function changeOf(row: Row): string | null {
  const text = str(row['change']);
  return text === '' ? (strs(row['change'])[0] ?? null) : text;
}

function touchesOf(source: Row): DdTouch[] {
  const edge =
    (kind: DdTouchKind) =>
    (row: Row): DdTouch[] => {
      const name = str(row['name']);
      return name === '' ? [] : [{ kind, name, change: changeOf(row) }];
    };
  return [
    ...recs(source['interfaceChanges']).flatMap(edge('interface')),
    ...recs(source['dataModelChanges']).flatMap(edge('stored data')),
    ...recs(source['otherArtifacts']).flatMap((row) => {
      const kind = str(row['kind']);
      return edge(ARTIFACT_KINDS.has(kind) ? (kind as DdTouchKind) : 'other')(row);
    }),
  ];
}

export function fromDetailedDesign(
  source: Row | null | undefined,
  options: DetailedDesignOptions = {},
): DetailedDesignModel | null {
  if (source === null || source === undefined) return null;
  const areas = areasOf(recs(source['files']), options);
  if (areas.length === 0) return null;
  const files = areas.flatMap((a) => a.files);
  const summary = strs(source['summary']);
  return {
    depth: str(source['depth']) || null,
    lead: summary[0] ?? null,
    more: summary.slice(1),
    counts: {
      new: files.filter((f) => f.status === 'new').length,
      changed: files.filter((f) => f.status === 'existing').length,
      removed: files.filter((f) => f.status === 'removed').length,
    },
    files: files.length,
    areas,
    touches: touchesOf(source),
    proof: recs(source['verification']).flatMap((v) => {
      const requirement = str(v['requirementId']);
      return requirement === ''
        ? []
        : [{ requirement, method: str(v['method']) || 'unstated', specs: strs(v['specs']).length }];
    }),
    watch: recs(source['weakestPoints']).flatMap((w) => {
      const text = str(w['text']);
      return text === '' ? [] : [text];
    }),
    openQuestions: recs(source['openQuestions']).length,
    diagrams: recs(source['diagrams']).flatMap((d) => {
      const mermaid = str(d['mermaid']);
      return mermaid === '' ? [] : [{ title: str(d['title']), mermaid }];
    }),
  };
}

/** A high-level design's component names by key, for `partName`. */
export function partNamesOf(design: Row | null | undefined): (key: string) => string | null {
  const names = new Map<string, string>();
  for (const c of recs(design?.['components'])) {
    const key = str(c['key']);
    const name = str(c['name']);
    if (key !== '' && name !== '') names.set(key, name);
  }
  return (key) => names.get(key) ?? null;
}
