// A list of parts a revise edits (obligation-list-review-and-scoped-revision 3.2): the one way
// every doer's `apply` replaces, inserts, deletes and reorders the entries of a keyed list — a
// design's components or its narrative's `###` sub-parts, a plan's phases or one phase's steps, a
// developer's reported files. The contract says what the list is (its ids, its items, how an
// edit's value becomes an item, where the list is written back); the edit semantics are here, so
// they cannot differ from one doer to the next. PURE.

import type { ReviseEdit } from '@rogo/api-schemas';
import { andMore, isRecord } from '@rogo/api-schemas/primitives';

import type { ReviseApplied } from './adapter.js';

// A new or replacing item, or why an edit's value cannot be one.
export type Made<T> = { item: T } | { error: string };

export interface PartList<T> {
  // The list as an `order` edit names it (`components`, `narrative`, `phases`, `P2`).
  name: string;
  // How one of its parts is named, for the refusals (`component <key>`, `<phase>.<step>`).
  partPattern: string;
  // The id an edit's part (or an `after` / `order` entry) names: `component P2` → `P2`.
  idOf(part: string): string;
  ids: string[];
  items: T[];
  // An id `order` and `insert … after` never move (the narrative's lead).
  fixedFirst?: string;
  // A new or replacing item from an edit's value (`old`: the item it replaces).
  make(value: unknown, id: string, old?: T): Made<T>;
  // The payload with the list written back.
  write(items: T[]): Record<string, unknown>;
  // The parts the payload has, for a refusal that names none of them.
  hint(): string;
}

/** One edit applied to a list of parts; the error names why it cannot apply. */
export function applyToList<T>(list: PartList<T>, edit: ReviseEdit, part: string): ReviseApplied {
  if (edit.op === 'order') {
    return orderList(
      list,
      edit.order.map((name) => list.idOf(name)),
      part,
    );
  }
  if (part === list.name) {
    return {
      error: `edit \`${list.name}\` part by part (\`${list.partPattern}\`), or reorder it with \`order\`.`,
    };
  }
  const id = list.idOf(part);
  const at = list.ids.indexOf(id);
  switch (edit.op) {
    case 'replace': {
      if (at === -1) return missingPart(list, part);
      const made = list.make(edit.value, id, list.items.at(at));
      return 'error' in made ? made : { payload: list.write(list.items.with(at, made.item)) };
    }
    case 'insert': {
      if (at !== -1) return { error: `\`${part}\` is already there — replace it instead.` };
      return insertInto(
        list,
        edit.value,
        id,
        edit.after === undefined ? null : list.idOf(edit.after),
      );
    }
    case 'delete': {
      return at === -1
        ? missingPart(list, part)
        : { payload: list.write(list.items.toSpliced(at, 1)) };
    }
    default: {
      return edit satisfies never;
    }
  }
}

function missingPart<T>(list: PartList<T>, part: string): ReviseApplied {
  return { error: `no \`${part}\` in the previous work. ${list.hint()}` };
}

// A new part: right after the part `after` names, or at the end — never before a fixed first
// part, and a fixed first part itself always at the front.
function insertInto<T>(
  list: PartList<T>,
  value: unknown,
  id: string,
  after: string | null,
): ReviseApplied {
  const made = list.make(value, id);
  if ('error' in made) return made;
  let position = list.ids.length;
  if (id === list.fixedFirst) position = 0;
  else if (after !== null) {
    const at = list.ids.indexOf(after);
    if (at === -1) return { error: `\`after\` names no part of \`${list.name}\`.` };
    position = at + 1;
  }
  return { payload: list.write(list.items.toSpliced(position, 0, made.item)) };
}

function orderList<T>(list: PartList<T>, order: readonly string[], part: string): ReviseApplied {
  if (part !== list.name) {
    return { error: `reorder the list itself: \`order\` on \`${list.name}\`.` };
  }
  const movable = list.ids.filter((id) => id !== list.fixedFirst);
  const wanted = order.filter((id) => id !== list.fixedFirst);
  if (!samePermutation(wanted, movable)) {
    const named = movable.map((id) => `\`${id}\``).join(', ');
    return { error: `\`order\` must name every part of \`${list.name}\` once: ${named}.` };
  }
  const byId = new Map(list.items.map((item, index) => [list.ids.at(index) ?? '', item]));
  const first = list.fixedFirst === undefined ? [] : [list.fixedFirst];
  const ids = [...first.filter((id) => byId.has(id)), ...wanted];
  return { payload: list.write(ids.flatMap((id) => byId.get(id) ?? [])) };
}

function samePermutation(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every((key) => b.includes(key));
}

/** The edits applied to a previous payload in order; the first that cannot apply is the error. */
export function applyEach(
  prev: Record<string, unknown>,
  edits: readonly ReviseEdit[],
  applyOne: (payload: Record<string, unknown>, edit: ReviseEdit) => ReviseApplied,
): ReviseApplied {
  let payload = structuredClone(prev);
  for (const [index, edit] of edits.entries()) {
    const applied = applyOne(payload, edit);
    if ('error' in applied) {
      const where = `edits[${String(index)}] (${edit.op} \`${edit.part}\`)`;
      return { error: `${where}: ${applied.error}` };
    }
    payload = applied.payload;
  }
  return { payload };
}

/** The parts of a payload as a refusal names them: the first 40, then how many more. */
export function partsHintOf(parts: readonly string[]): string {
  const shown = andMore(
    parts.map((part) => `\`${part}\``),
    40,
  );
  return `Its parts: ${shown.join(', ')}.`;
}

/** An object entry made from an edit's value, its id field filled from the part when absent. */
export function keyedEntryOf(
  value: unknown,
  idField: string,
  id: string,
  sameId: (a: string, b: string) => boolean = (a, b) => a === b,
): Made<Record<string, unknown>> {
  if (!isRecord(value)) return { error: 'the value must be the whole entry, an object.' };
  const own = Object.getOwnPropertyDescriptor(value, idField)?.value as unknown;
  if (own === undefined) return { item: { ...value, [idField]: id } };
  if (typeof own !== 'string' || !sameId(own, id)) {
    return {
      error: `the value's \`${idField}\` (${JSON.stringify(own)}) is not the part's (\`${id}\`) — rename by deleting the part and inserting the new one.`,
    };
  }
  return { item: value };
}
