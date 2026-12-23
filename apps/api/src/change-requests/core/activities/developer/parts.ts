// The developer's parts (obligation-list-review-and-scoped-revision 3.2): what a revise edits, and
// what `whatChanged` reports between two deliveries — one vocabulary, the file paths of its
// report (`fileChanges`, one entry per file).
//
// The work itself is the work tree, which already holds the previous delivery: the developer fixes
// the code there, on top of it, and the scope rule diffs the tree against the delivered one (3.5).
// What a revise envelope edits is the REPORT of that work — the entry of each file whose change it
// fixes, by path: `replace` it, `insert` the entry of a file it newly touches, `delete` the entry
// of a file it took back, `order` on `fileChanges` — so every other file's entry carries over as
// it was reviewed, never re-typed.
//
// No other field is a part. The phase's `summary` is the envelope's own field, replaced whole when
// sent; the steps are every run's own (`onRunStart` resets them, the gate holds THIS run to them),
// so the base's are never carried — the envelope reports them again; the protocol's fields and the
// answers (`documentConformance`, merged by obligation) are the envelope's own. PURE.
// Final statuses are separately named `step <id>` by the scope rule; they are never edit parts.

import type { ReviseEdit } from '@rogo/api-schemas';
import { isRecord } from '@rogo/api-schemas/primitives';

import type { ReviseApplied } from '../../review-protocol/adapter.js';
import { fileOfAnchor } from '../../review-protocol/adapter.js';
import type { PartList } from '../../review-protocol/part-list.js';
import {
  applyEach,
  applyToList,
  keyedEntryOf,
  partsHintOf,
} from '../../review-protocol/part-list.js';

import type { SubmitFileChangesInput } from './schema.js';

const FILE_CHANGES = 'fileChanges';

// What a revise sends as the envelope's own fields, never as an edit.
const OWN_FIELD = "send it as the envelope's own field";
const NOT_PARTS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    summary: "send the phase's new summary as the envelope's own `summary` — it replaces the old",
    steps:
      "send every step's final status as the envelope's own `steps` — each run reports them again",
    deferredSpecs:
      "send the whole new list as the envelope's own `deferredSpecs` — it replaces the old; absent, the old stands",
    deviations:
      "send the whole new list as the envelope's own `deviations` — it replaces the old; absent, the old stands",
    replies: OWN_FIELD,
    weakestPoints: OWN_FIELD,
    answers: OWN_FIELD,
    readyCheck: OWN_FIELD,
    decisions: OWN_FIELD,
    assumptions: OWN_FIELD,
    fixes: OWN_FIELD,
    responses: OWN_FIELD,
    responseBase: 'Rogo binds this to the checked revision base',
    documentConformance:
      "send the answer rows you change as the envelope's own `documentConformance` — the others carry over",
  }),
);

// The per-run fields a revise never carries from its base: the steps, and a final fix's ask for a
// design change (final-review-sends-fixes-to-developer 2.3) — the next fix asks again, or not.
const PER_RUN_FIELDS: ReadonlySet<string> = new Set(['steps', 'needsDesignChange']);

/** Every editable part of a change report: the path of each file it reports. */
export function developerPartsOf(payload: SubmitFileChangesInput): string[] {
  return payload.fileChanges.map((change) => change.filePath);
}

/** One file's reported change, as an edit of it replaces it; undefined when it reports none. */
export function developerPartValue(payload: SubmitFileChangesInput, part: string): unknown {
  const path = pathOf(part);
  return payload.fileChanges.find((change) => pathOf(change.filePath) === path);
}

/**
 * The edits applied to a previous report, in order; the first that cannot apply is the error.
 * The base's steps are left behind: each run reports its own.
 */
export function applyDeveloperEdits(
  prev: SubmitFileChangesInput,
  edits: readonly ReviseEdit[],
): ReviseApplied {
  const base = Object.fromEntries(
    Object.entries(prev).filter(([field]) => !PER_RUN_FIELDS.has(field)),
  );
  return applyEach(base, edits, applyOne);
}

function applyOne(payload: Record<string, unknown>, edit: ReviseEdit): ReviseApplied {
  const part = edit.part.trim();
  const notPart = NOT_PARTS.get(part);
  if (notPart !== undefined) return { error: `\`${part}\` is not a part — ${notPart}.` };
  return applyToList(fileList(payload), edit, part === FILE_CHANGES ? part : pathOf(part));
}

function fileList(payload: Record<string, unknown>): PartList<Record<string, unknown>> {
  const listed = Object.getOwnPropertyDescriptor(payload, FILE_CHANGES)?.value as unknown;
  const items = Array.isArray(listed) ? listed.filter((entry) => isRecord(entry)) : [];
  const ids = items.map((change) =>
    typeof change['filePath'] === 'string' ? pathOf(change['filePath']) : '',
  );
  return {
    name: FILE_CHANGES,
    partPattern: '<file path>',
    idOf: (part) => pathOf(part),
    ids,
    items,
    make: (value, id) => keyedEntryOf(value, 'filePath', id, (a, b) => pathOf(a) === pathOf(b)),
    write: (next) => ({ ...payload, [FILE_CHANGES]: next }),
    hint: () => partsHintOf(ids),
  };
}

// A part as a repo-relative path (`./src/a.ts` and `src/a.ts` name one file); a part that names
// no file (it has whitespace) as it was written, for the refusal to quote.
function pathOf(part: string): string {
  return fileOfAnchor(part) ?? part.trim();
}
