// The detailed design's parts (obligation-list-review-and-scoped-revision 3.2, as the
// architect's `parts.ts`): what a revise edits, and what `whatChanged` reports between two
// deliveries — one vocabulary.
//
//   <field>                  a top-level field compared whole (`summary`, `verification`, …)
//   narrative <slug>         one `### ` sub-part of `narrative`, by its heading's slug; the text
//                            before the first heading is `narrative _lead`
//   file <path>              one file, by its path
//   artifact <kind>:<name>   one other artifact, by its kind and name
//   claim <id>               one claim about what exists, by its id (`claim k3`)
//
// The protocol's own fields (`replies`, `weakestPoints`, `answers`, `readyCheck`, `fixes`) and
// the answers (`documentConformance`, merged by obligation) are no part. PURE.

import type { ReviseEdit } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { ReviseApplied } from '../../review-protocol/adapter.js';
import type { PartList } from '../../review-protocol/part-list.js';
import {
  applyEach,
  applyToList,
  keyedEntryOf,
  partsHintOf,
} from '../../review-protocol/part-list.js';
import type { NarrativePart } from '../solution-design/parts.js';
import {
  joinNarrative,
  NARRATIVE_LEAD,
  narrativePartOf,
  narrativeParts,
} from '../solution-design/parts.js';

import type { SubmitDetailedDesignInput } from './schema.js';
import { submitDetailedDesignSchema } from './schema.js';

interface KeyedList {
  field: 'files' | 'otherArtifacts' | 'claims';
  prefix: string;
  keyOf(entry: Record<string, unknown>): string;
  // The entry's own id field, when its key is one: an edit's value may leave it out (the part
  // names it) and may not name another.
  idField?: string;
}

const KEYED_LISTS: readonly KeyedList[] = [
  { field: 'files', prefix: 'file', keyOf: (entry) => stringOr(entry['path']) },
  {
    field: 'otherArtifacts',
    prefix: 'artifact',
    keyOf: (entry) => `${stringOr(entry['kind'])}:${stringOr(entry['name'])}`,
  },
  { field: 'claims', prefix: 'claim', keyOf: (entry) => stringOr(entry['id']), idField: 'id' },
];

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
  }),
);
const PROTOCOL_FIELDS: ReadonlySet<string> = new Set(NOT_PARTS.keys());
const KEYED_FIELDS: ReadonlySet<string> = new Set(KEYED_LISTS.map((list) => list.field));
const NARRATIVE = 'narrative';
const NARRATIVE_PREFIX = 'narrative ';

const DETAIL_FIELDS: ReadonlySet<string> = new Set(
  submitDetailedDesignSchema.options.flatMap((option) => Object.keys(option.shape)),
);

/** Every editable part of a detailed design, in `whatChanged`'s vocabulary. */
export function detailedDesignPartsOf(payload: SubmitDetailedDesignInput): string[] {
  const record = payload as unknown as Record<string, unknown>;
  const fields = Object.entries(record)
    .filter(([field, value]) => value !== undefined && isFieldPart(field))
    .map(([field]) => field);
  return [
    ...fields,
    ...narrativeParts(payload.narrative).map((part) => `${NARRATIVE_PREFIX}${part.id}`),
    ...KEYED_LISTS.flatMap((list) =>
      listOf(record, list.field).map((entry) => `${list.prefix} ${list.keyOf(entry)}`),
    ),
  ];
}

function isFieldPart(field: string): boolean {
  return field !== NARRATIVE && !KEYED_FIELDS.has(field) && !PROTOCOL_FIELDS.has(field);
}

/** Each top-level field that is compared whole. */
export function detailedDesignFieldsOf(
  payload: SubmitDetailedDesignInput,
): { field: string; value: unknown }[] {
  return Object.entries(payload as Record<string, unknown>)
    .filter(([field]) => isFieldPart(field))
    .map(([field, value]) => ({ field, value }));
}

/** The narrative's sub-parts as `changedKeys` compares them: trailing whitespace is no change. */
export function detailedNarrativeEntriesOf(payload: SubmitDetailedDesignInput): NarrativePart[] {
  return narrativeParts(payload.narrative).map((part) => ({
    id: part.id,
    text: part.text.trimEnd(),
  }));
}

/** The files, artifacts and claims, keyed as their parts are. */
export function detailedLinesOf(
  payload: SubmitDetailedDesignInput,
): { key: string; value: unknown }[] {
  const record = payload as unknown as Record<string, unknown>;
  return KEYED_LISTS.flatMap((list) =>
    listOf(record, list.field).map((entry) => ({
      key: `${list.prefix} ${list.keyOf(entry)}`,
      value: entry,
    })),
  );
}

/** One part's value, as an edit of it replaces it; undefined when it has none. */
export function detailedDesignPartValue(payload: SubmitDetailedDesignInput, part: string): unknown {
  const record = payload as unknown as Record<string, unknown>;
  if (part.startsWith(NARRATIVE_PREFIX)) {
    const id = part.slice(NARRATIVE_PREFIX.length).trim();
    return narrativeParts(payload.narrative).find((entry) => entry.id === id)?.text;
  }
  const keyed = KEYED_LISTS.find((list) => part.startsWith(`${list.prefix} `));
  if (keyed !== undefined) {
    const key = part.slice(keyed.prefix.length + 1).trim();
    return listOf(record, keyed.field).find((entry) => keyed.keyOf(entry) === key);
  }
  if (!isFieldPart(part)) return undefined;
  return Object.entries(record).find(([field]) => field === part)?.[1];
}

/** The edits applied to a previous detail, in order; the first that cannot apply is the error. */
export function applyDetailedDesignEdits(
  prev: SubmitDetailedDesignInput,
  edits: readonly ReviseEdit[],
): ReviseApplied {
  return applyEach(prev, edits, applyOne);
}

function applyOne(payload: Record<string, unknown>, edit: ReviseEdit): ReviseApplied {
  const part = edit.part.trim();
  if (part === NARRATIVE || part.startsWith(NARRATIVE_PREFIX)) {
    return applyNarrative(payload, edit, part);
  }
  const keyed = KEYED_LISTS.find(
    (list) => part === list.field || part.startsWith(`${list.prefix} `),
  );
  if (keyed !== undefined) return applyToList(keyedList(payload, keyed), edit, part);
  return applyField(payload, edit, part);
}

function applyField(
  payload: Record<string, unknown>,
  edit: ReviseEdit,
  field: string,
): ReviseApplied {
  const notPart = NOT_PARTS.get(field);
  if (notPart !== undefined) return { error: `\`${field}\` is not a part — ${notPart}.` };
  if (!DETAIL_FIELDS.has(field)) {
    return { error: `the detailed design has no part \`${field}\`. ${partsHint(payload)}` };
  }
  const present = Object.entries(payload).some(
    ([key, value]) => key === field && value !== undefined,
  );
  switch (edit.op) {
    case 'replace': {
      return { payload: { ...payload, [field]: edit.value } };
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
        error: `\`${field}\` is not a list of parts — only files, other artifacts, claims and the narrative are reordered.`,
      };
    }
    default: {
      return edit satisfies never;
    }
  }
}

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
    make: (value, id) => {
      if (list.idField !== undefined) return keyedEntryOf(value, list.idField, id);
      return isRecord(value)
        ? { item: value }
        : { error: 'the value must be the whole entry, an object.' };
    },
    write: (next) => ({ ...payload, [list.field]: next }),
    hint: () => partsHint(payload),
  };
}

function applyNarrative(
  payload: Record<string, unknown>,
  edit: ReviseEdit,
  part: string,
): ReviseApplied {
  const { narrative } = payload;
  if (typeof narrative !== 'string') return { error: 'the detailed design has no narrative.' };
  const parts = narrativeParts(narrative);
  const list: PartList<NarrativePart> = {
    name: NARRATIVE,
    partPattern: 'narrative <slug>',
    idOf: idAfter(NARRATIVE),
    ids: parts.map((entry) => entry.id),
    items: parts,
    fixedFirst: NARRATIVE_LEAD,
    make: (value, id, old) => narrativePartOf(value, id, old),
    write: (next) => ({ ...payload, [NARRATIVE]: joinNarrative(next) }),
    hint: () => partsHint(payload),
  };
  return applyToList(list, edit, part);
}

function idAfter(prefix: string): (part: string) => string {
  return (part) =>
    part.startsWith(`${prefix} `) ? part.slice(prefix.length + 1).trim() : part.trim();
}

function partsHint(payload: Record<string, unknown>): string {
  return partsHintOf(detailedDesignPartsOf(payload as unknown as SubmitDetailedDesignInput));
}

function listOf(payload: Record<string, unknown>, field: string): Record<string, unknown>[] {
  const value = Object.entries(payload).find(([key]) => key === field)?.[1];
  return Array.isArray(value) ? value.filter((entry) => isRecord(entry)) : [];
}

function stringOr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
