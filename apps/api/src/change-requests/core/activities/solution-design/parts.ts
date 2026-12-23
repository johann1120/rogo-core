// The solution design's parts (obligation-list-review-and-scoped-revision 3.2): what a revise
// edits, and what `whatChanged` reports between two deliveries — one vocabulary.
//
//   <field>               a top-level field compared whole (`context`, `goals`, `highLevel`, …);
//                         `approach` is its summary and diagrams — its narrative is split below
//   narrative <slug>      one `### ` sub-part of `approach.narrative`, by its heading's slug
//                         (`### Side effects` → `narrative side-effects`; a repeated heading gets
//                         `-2`, `-3`); the text before the first heading is `narrative _lead`
//   component <key>       one component, by its key (its name when it has none)
//   decision <id>         one decision, by id
//   alternative <id>      one alternative, by id
//   claim <id>            one claim about what exists, by its id (`claim k3`, verified-review-cycle
//                         11.1)
//   interface <id>        one interface between components, by its id (`interface I2`,
//                         design-levels-adoption 5.1)
//
// The fields a design stored before 5.2 carries — interface and data-model changes, verification,
// analyses — are no part either: a revise of such a design carries them from its base and never
// edits them (`server-filled.ts`, plan 6.6).
//
// The protocol's own fields (`replies`, `weakestPoints`, `answers`, `readyCheck`, `fixes`) are no
// part: a revise sends them as the envelope's own fields; nor are the answers
// (`documentConformance`, merged by obligation) or the registry Rogo derives
// (`derivedRequirements`). PURE.

import type { ReviseEdit } from '@rogo/api-schemas';
import { LEGACY_DESIGN_FIELDS } from '@rogo/api-schemas';
import { type Heading, headings, isRecord } from '@rogo/api-schemas/primitives';

import { slugify } from '../../../../shared/core/domain/slug.js';
import type { ReviseApplied } from '../../review-protocol/adapter.js';
import type { Made, PartList } from '../../review-protocol/part-list.js';
import { applyEach, applyToList, partsHintOf } from '../../review-protocol/part-list.js';

import type { SubmitDesignInput } from './schema.js';
import { submitDesignSchema } from './schema.js';

export const NARRATIVE_LEAD = '_lead';

// The keyed lists: each entry is its own part.
interface KeyedList {
  field: 'components' | 'decisions' | 'alternatives' | 'claims' | 'interfaces';
  prefix: string;
  keyOf(entry: Record<string, unknown>): string;
}

const KEYED_LISTS: readonly KeyedList[] = [
  {
    field: 'components',
    prefix: 'component',
    keyOf: (entry) => stringOr(entry['key'], stringOr(entry['name'], '')),
  },
  { field: 'decisions', prefix: 'decision', keyOf: (entry) => stringOr(entry['id'], '') },
  { field: 'alternatives', prefix: 'alternative', keyOf: (entry) => stringOr(entry['id'], '') },
  { field: 'claims', prefix: 'claim', keyOf: (entry) => stringOr(entry['id'], '') },
  { field: 'interfaces', prefix: 'interface', keyOf: (entry) => stringOr(entry['id'], '') },
];

// What a revise sends as the envelope's own fields, never as an edit — the protocol's fields and
// the answers (merged by obligation) — and the registry Rogo builds from the decisions.
const NOT_PARTS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    replies: "send it as the envelope's own field",
    weakestPoints: "send it as the envelope's own field",
    answers: "send it as the envelope's own field",
    readyCheck: "send it as the envelope's own field",
    fixes: "send it as the envelope's own field",
    responses: "send it as the envelope's own field",
    responseBase: 'Rogo binds this to the checked revision base',
    documentConformance:
      "send the answer rows you change as the envelope's own `documentConformance` — the others carry over",
    derivedRequirements:
      "Rogo builds it from the decisions' own `derivedRequirements` — edit the decision instead",
  }),
);
const PROTOCOL_FIELDS: ReadonlySet<string> = new Set(NOT_PARTS.keys());
const KEYED_FIELDS: ReadonlySet<string> = new Set(KEYED_LISTS.map((list) => list.field));
// Carried from a revise's base, never edited (5.2).
const LEGACY_FIELDS: ReadonlySet<string> = new Set(LEGACY_DESIGN_FIELDS);

// Every top-level field a design is submitted with, at either depth — the fields a revise edits.
const DESIGN_FIELDS: ReadonlySet<string> = new Set(
  submitDesignSchema.options.flatMap((option) => Object.keys(option.shape)),
);

// ── the narrative's sub-parts ───────────────────────────────────────────────

export interface NarrativePart {
  // The slug of its heading (`slugify`: a stored id, kept as it was), or `_lead` for the text
  // before the first one.
  id: string;
  // Its text: the `### ` heading line and everything to the next one.
  text: string;
}

// The `###` headings that cut a narrative: `headings` at level 3 (the shared rule — none inside
// fenced code, a closing `#` run stripped), each with text; an empty `###` names no sub-part.
function subHeadings(narrative: string): Heading[] {
  return headings(narrative, { levels: [3] }).filter((heading) => heading.text !== '');
}

/** `approach.narrative` cut at each `### ` heading outside a code fence. */
export function narrativeParts(narrative: string): NarrativePart[] {
  // 1-based heading lines over `split('\n')`'s indexes: `splitLines` counts the same lines.
  const cuts = new Map(subHeadings(narrative).map((heading) => [heading.line - 1, heading.text]));
  const parts: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }];
  // Split on `\n` and joined back below, so each part keeps its bytes.
  for (const [index, line] of narrative.split('\n').entries()) {
    const heading = cuts.get(index);
    if (heading === undefined) parts.at(-1)?.lines.push(line);
    else parts.push({ heading, lines: [line] });
  }
  const seen = new Map<string, number>();
  return parts.flatMap((part) => {
    const text = part.lines.join('\n');
    if (part.heading === null) return text.trim() === '' ? [] : [{ id: NARRATIVE_LEAD, text }];
    const slug = slugify(part.heading);
    const count = (seen.get(slug) ?? 0) + 1;
    seen.set(slug, count);
    return [{ id: count === 1 ? slug : `${slug}-${String(count)}`, text }];
  });
}

/** The narrative rebuilt from its sub-parts, the lead first. */
export function joinNarrative(parts: readonly NarrativePart[]): string {
  return parts.map((part) => part.text.trimEnd()).join('\n\n');
}

// ── what a payload's parts are ──────────────────────────────────────────────

/** Every editable part of a design, in `whatChanged`'s vocabulary. */
export function designPartsOf(payload: SubmitDesignInput): string[] {
  const record = payload as unknown as Record<string, unknown>;
  const fields = Object.entries(record)
    .filter(([field, value]) => value !== undefined && isFieldPart(field))
    .map(([field]) => field);
  return [
    ...fields,
    ...narrativeParts(payload.approach.narrative).map((part) => `narrative ${part.id}`),
    ...KEYED_LISTS.flatMap((list) =>
      listOf(record, list.field).map((entry) => `${list.prefix} ${list.keyOf(entry)}`),
    ),
  ];
}

function isFieldPart(field: string): boolean {
  return !KEYED_FIELDS.has(field) && !PROTOCOL_FIELDS.has(field) && !LEGACY_FIELDS.has(field);
}

/** Each top-level field compared whole — `approach` without its narrative. */
export function designFieldsOf(payload: SubmitDesignInput): { field: string; value: unknown }[] {
  return Object.entries(payload as Record<string, unknown>).map(([field, value]) => ({
    field,
    value: field === 'approach' ? approachWithoutNarrative(value) : value,
  }));
}

/** The narrative's sub-parts as `changedKeys` compares them: trailing whitespace is no change. */
export function narrativeEntriesOf(payload: SubmitDesignInput): NarrativePart[] {
  return narrativeParts(payload.approach.narrative).map((part) => ({
    id: part.id,
    text: part.text.trimEnd(),
  }));
}

/** One part's value in a design, as an edit of it replaces it; undefined when it has none. */
export function designPartValue(payload: SubmitDesignInput, part: string): unknown {
  const record = payload as unknown as Record<string, unknown>;
  if (part.startsWith(NARRATIVE_PREFIX)) {
    const id = part.slice(NARRATIVE_PREFIX.length).trim();
    return narrativeParts(payload.approach.narrative).find((entry) => entry.id === id)?.text;
  }
  const keyed = KEYED_LISTS.find((list) => part.startsWith(`${list.prefix} `));
  if (keyed !== undefined) {
    const key = part.slice(keyed.prefix.length + 1).trim();
    return listOf(record, keyed.field).find((entry) => keyed.keyOf(entry) === key);
  }
  if (!isFieldPart(part)) return undefined;
  const entry = Object.entries(record).find(([field]) => field === part);
  return part === 'approach' ? approachWithoutNarrative(entry?.[1]) : entry?.[1];
}

function approachWithoutNarrative(value: unknown): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'narrative'));
}

// ── apply ───────────────────────────────────────────────────────────────────

const NARRATIVE_PREFIX = 'narrative ';

/** The edits applied to a previous design, in order; the first that cannot apply is the error. */
export function applyDesignEdits(
  prev: SubmitDesignInput,
  edits: readonly ReviseEdit[],
): ReviseApplied {
  return applyEach(prev, edits, applyOne);
}

function applyOne(payload: Record<string, unknown>, edit: ReviseEdit): ReviseApplied {
  const part = edit.part.trim();
  if (part === 'narrative' || part.startsWith(NARRATIVE_PREFIX)) {
    return applyNarrative(payload, edit, part);
  }
  const keyed = KEYED_LISTS.find(
    (list) => part === list.field || part.startsWith(`${list.prefix} `),
  );
  if (keyed !== undefined) return applyToList(keyedList(payload, keyed), edit, part);
  return applyField(payload, edit, part);
}

// A top-level field: replaced, inserted where it is absent, or deleted.
function applyField(
  payload: Record<string, unknown>,
  edit: ReviseEdit,
  field: string,
): ReviseApplied {
  const notPart = NOT_PARTS.get(field);
  if (notPart !== undefined) return { error: `\`${field}\` is not a part — ${notPart}.` };
  if (LEGACY_FIELDS.has(field)) {
    return {
      error: `\`${field}\` is the detailed design's, not the architect's — it carries from your previous work unchanged and is not edited. ${partsHint(payload)}`,
    };
  }
  if (!DESIGN_FIELDS.has(field)) {
    return { error: `the design has no part \`${field}\`. ${partsHint(payload)}` };
  }
  const present = Object.entries(payload).some(
    ([key, value]) => key === field && value !== undefined,
  );
  switch (edit.op) {
    case 'replace': {
      const value = field === 'approach' ? approachOf(payload, edit.value) : edit.value;
      return { payload: { ...payload, [field]: value } };
    }
    case 'insert': {
      if (present) return { error: `\`${field}\` is already there — replace it instead.` };
      return { payload: { ...payload, [field]: edit.value } };
    }
    case 'delete': {
      return {
        payload: Object.fromEntries(Object.entries(payload).filter(([key]) => key !== field)),
      };
    }
    case 'order': {
      return {
        error: `\`${field}\` is not a list of parts — only components, decisions, alternatives, claims, interfaces and the narrative are reordered.`,
      };
    }
    default: {
      return edit satisfies never;
    }
  }
}

// `approach` replaced: its summary and diagrams; the narrative stays unless the value carries one.
function approachOf(payload: Record<string, unknown>, value: unknown): unknown {
  if (!isRecord(value)) return value;
  const before = isRecord(payload['approach']) ? payload['approach'] : {};
  return value['narrative'] === undefined ? { ...value, narrative: before['narrative'] } : value;
}

// ── a list of parts: a keyed list, or the narrative's sub-parts (`part-list.ts`) ──

function keyedList(
  payload: Record<string, unknown>,
  list: KeyedList,
): PartList<Record<string, unknown>> {
  const items = listOf(payload, list.field);
  return {
    name: list.field,
    partPattern: `${list.prefix} <id>`,
    idOf: idAfter(list.prefix),
    ids: items.map((entry) => list.keyOf(entry)),
    items,
    make: (value) =>
      isRecord(value)
        ? { item: value }
        : { error: 'the value must be the whole entry, an object.' },
    write: (next) => ({ ...payload, [list.field]: next }),
    hint: () => partsHint(payload),
  };
}

function applyNarrative(
  payload: Record<string, unknown>,
  edit: ReviseEdit,
  part: string,
): ReviseApplied {
  const approach = isRecord(payload['approach']) ? payload['approach'] : null;
  const narrative = approach?.['narrative'];
  if (approach === null || typeof narrative !== 'string') {
    return { error: 'the design has no narrative.' };
  }
  const parts = narrativeParts(narrative);
  const list: PartList<NarrativePart> = {
    name: 'narrative',
    partPattern: 'narrative <slug>',
    idOf: idAfter('narrative'),
    ids: parts.map((entry) => entry.id),
    items: parts,
    fixedFirst: NARRATIVE_LEAD,
    make: (value, id, old) => narrativePartOf(value, id, old),
    write: (next) => ({ ...payload, approach: { ...approach, narrative: joinNarrative(next) } }),
    hint: () => partsHint(payload),
  };
  return applyToList(list, edit, part);
}

// A narrative sub-part from an edit's text: a replaced one keeps its heading when the text leaves
// it out; a new one other than the lead starts with its `### ` heading (its first line one of
// `subHeadings`). The detailed design's narrative is edited the same way.
export function narrativePartOf(
  value: unknown,
  id: string,
  old: NarrativePart | undefined,
): Made<NarrativePart> {
  if (typeof value !== 'string')
    return { error: 'the value must be the sub-part’s text, a string.' };
  const headed = subHeadings(value.trimStart()).at(0)?.line === 1;
  if (old === undefined) {
    if (id !== NARRATIVE_LEAD && !headed) {
      return { error: 'a new sub-part starts with its `### ` heading line.' };
    }
    return { item: { id, text: value.trimStart() } };
  }
  if (old.id === NARRATIVE_LEAD || headed) return { item: { id, text: value } };
  const heading = old.text.split('\n')[0] ?? '';
  return { item: { id, text: `${heading}\n\n${value.trimStart()}` } };
}

// The id a part of a list names: `component P2` → `P2`; a bare id as it is.
function idAfter(prefix: string): (part: string) => string {
  return (part) =>
    part.startsWith(`${prefix} `) ? part.slice(prefix.length + 1).trim() : part.trim();
}

function partsHint(payload: Record<string, unknown>): string {
  return partsHintOf(designPartsOf(payload as unknown as SubmitDesignInput));
}

function listOf(payload: Record<string, unknown>, field: string): Record<string, unknown>[] {
  const value = Object.entries(payload).find(([key]) => key === field)?.[1];
  return Array.isArray(value) ? value.filter((entry) => isRecord(entry)) : [];
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value !== '' ? value : fallback;
}
