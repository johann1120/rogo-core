// Format-preserving edits to a code-map file — the central list
// `_rogo/functional-area-list.yaml` and a folder's `_rogo/policy.yaml` — for
// the one place Rogo writes the map (`promote-map.ts`).
//
// The `yaml` library keeps comments and key order when a parsed document is
// changed and printed again, but it prints EVERY scalar again too: a long
// `purpose` folded by hand at 100 columns comes back folded at 80, or on one
// line. On Rogo's own list that rewrites hundreds of lines nobody touched, and
// a map proposal's PR diff would bury the one entry it adds. So an edit is
// spliced into the source text instead, at the positions the parser reports:
// only the pair or the entry that changes is printed, everything else stays
// byte for byte.
//
// Safe by construction: the spliced text is parsed again and must hold
// exactly what the same edits applied through the library's document API
// hold. A layout the splice does not handle (a flow collection, an empty
// map, a value with no position), or any disagreement, falls back to printing
// the edited document — correct, just noisier.
//
// PURE: text in, text out.

import { isDeepStrictEqual } from 'node:util';

import type { Document } from 'yaml';
import { isMap, isScalar, isSeq, parseDocument, stringify } from 'yaml';

export type YamlPath = readonly (string | number)[];

export type YamlEdit =
  // Set `key` in the block map at `path` ([] = the top level): the pair is
  // printed again where it stands, or appended to the map.
  | { kind: 'set'; path: YamlPath; key: string; value: unknown }
  | { kind: 'delete'; path: YamlPath; key: string }
  // Insert `value` as item `index` of the block sequence at `path`.
  | { kind: 'insert'; path: YamlPath; index: number; value: unknown };

// New content is folded where hand-written map files fold theirs.
const LINE_WIDTH = 100;

/**
 * `source` with `edits` applied in order — each against the text the ones
 * before it produced. Throws when an edit's target is not there (a `set`
 * into something that is not a map, an `insert` into something that is not
 * a sequence): the caller built the edits from the same file, so that is a
 * bug, not a state.
 */
export function editYaml(source: string, edits: readonly YamlEdit[]): string {
  const expected = applyToDocument(source, edits);
  let spliced: string | null = source;
  for (const edit of edits) {
    if (spliced === null) break;
    spliced = splice(spliced, edit);
  }
  if (spliced !== null && holdsTheSame(spliced, expected)) return spliced;
  return expected.toString({ lineWidth: LINE_WIDTH });
}

// ── the reference: the library's own document API ─────────────────────────

function applyToDocument(source: string, edits: readonly YamlEdit[]): Document {
  const doc = parseDocument(source);
  for (const edit of edits) {
    if (edit.kind === 'set') {
      doc.setIn([...edit.path, edit.key], doc.createNode(edit.value));
      continue;
    }
    if (edit.kind === 'delete') {
      doc.deleteIn([...edit.path, edit.key]);
      continue;
    }
    const seq = doc.getIn(edit.path, true);
    if (!isSeq(seq)) throw new Error(`no sequence at ${edit.path.join('.')} to insert into`);
    seq.items.splice(edit.index, 0, doc.createNode(edit.value));
  }
  return doc;
}

function holdsTheSame(text: string, expected: Document): boolean {
  const reparsed = parseDocument(text);
  return reparsed.errors.length === 0 && isDeepStrictEqual(reparsed.toJS(), expected.toJS());
}

// ── the splice ─────────────────────────────────────────────────────────────

// One edit against the current text, or null when its layout is not one the
// splice handles.
function splice(source: string, edit: YamlEdit): string | null {
  const doc = parseDocument(source);
  if (doc.errors.length > 0) return null;
  if (edit.kind === 'set') return spliceSet(source, doc, edit);
  if (edit.kind === 'delete') return spliceDelete(source, doc, edit);
  return spliceInsert(source, doc, edit);
}

function spliceDelete(
  source: string,
  doc: Document,
  edit: Extract<YamlEdit, { kind: 'delete' }>,
): string | null {
  const map = edit.path.length === 0 ? doc.contents : doc.getIn(edit.path, true);
  if (!isMap(map) || map.flow === true) return null;
  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === edit.key);
  if (pair === undefined) return source;
  if (!isScalar(pair.key) || pair.key.range == null || !isNodeWithRange(pair.value)) return null;
  const start = lineStartOf(source, pair.key.range[0]);
  if (source.slice(start, pair.key.range[0]).trim() !== '') return null;
  return source.slice(0, start) + source.slice(pair.value.range[2]);
}

function spliceSet(
  source: string,
  doc: Document,
  edit: Extract<YamlEdit, { kind: 'set' }>,
): string | null {
  const map = edit.path.length === 0 ? doc.contents : doc.getIn(edit.path, true);
  if (!isMap(map) || map.flow === true || map.items.length === 0) return null;
  const firstKey = map.items[0]?.key;
  if (!isScalar(firstKey) || firstKey.range == null) return null;
  const keyColumn = columnOf(source, firstKey.range[0]);

  const pair = map.items.find((item) => isScalar(item.key) && item.key.value === edit.key);
  if (pair === undefined) {
    // Appended after the map's last pair, at its keys' indentation.
    const last = map.items.at(-1)?.value;
    const at = isNodeWithRange(last) ? last.range[2] : null;
    if (at === null) return null;
    const text = `${' '.repeat(keyColumn)}${pairText(edit.key, edit.value, keyColumn)}\n`;
    return insertLines(source, at, text);
  }

  if (!isScalar(pair.key) || pair.key.range == null || !isNodeWithRange(pair.value)) return null;
  const start = pair.key.range[0];
  const end = pair.value.range[1];
  // A block value's range ends with its newline; a plain one's does not (a
  // trailing comment after it stays where it is).
  const newline = source.slice(start, end).endsWith('\n') ? '\n' : '';
  const text = pairText(edit.key, edit.value, columnOf(source, start)) + newline;
  return source.slice(0, start) + text + source.slice(end);
}

function spliceInsert(
  source: string,
  doc: Document,
  edit: Extract<YamlEdit, { kind: 'insert' }>,
): string | null {
  const seq = doc.getIn(edit.path, true);
  if (!isSeq(seq) || seq.flow === true) return null;
  const first = seq.items[0];
  if (!isNodeWithRange(first)) return null;
  // Every item line starts `<indent>- `; the new one does too.
  const lineStart = lineStartOf(source, first.range[0]);
  const prefix = source.slice(lineStart, first.range[0]);
  if (prefix.trim() !== '-') return null;
  const dashColumn = prefix.indexOf('-');

  const before = edit.index > 0 ? seq.items[Math.min(edit.index, seq.items.length) - 1] : null;
  let at: number;
  if (before === null) {
    at = lineStart;
  } else if (isNodeWithRange(before)) {
    at = before.range[2];
  } else {
    return null;
  }
  const text = shift(stringify([edit.value], { lineWidth: LINE_WIDTH }), dashColumn, true);
  return insertLines(source, at, text);
}

// ── text helpers ───────────────────────────────────────────────────────────

interface NodeWithRange {
  range: [number, number, number];
}

function isNodeWithRange(value: unknown): value is NodeWithRange {
  if (value === null || typeof value !== 'object' || !('range' in value)) return false;
  const range = (value as { range?: unknown }).range;
  return Array.isArray(range) && range.length === 3;
}

// `key: value` as the library prints it, its second and later lines indented
// to sit under a key at `column`. No trailing newline.
function pairText(key: string, value: unknown, column: number): string {
  return shift(stringify({ [key]: value }, { lineWidth: LINE_WIDTH }), column, false).replace(
    /\n$/,
    '',
  );
}

// Every line of `text` moved right by `column`, the first one too or not.
// Empty lines stay empty.
function shift(text: string, column: number, firstLine: boolean): string {
  const pad = ' '.repeat(column);
  return text
    .split('\n')
    .map((line, at) => (line === '' || (at === 0 && !firstLine) ? line : pad + line))
    .join('\n');
}

// Lines inserted at `at`, which must be a line start (or the end of a file
// with no final newline).
function insertLines(source: string, at: number, text: string): string | null {
  if (at > 0 && source[at - 1] !== '\n') {
    if (at < source.length) return null;
    return `${source}\n${text}`;
  }
  return source.slice(0, at) + text + source.slice(at);
}

function lineStartOf(source: string, offset: number): number {
  return source.lastIndexOf('\n', offset - 1) + 1;
}

function columnOf(source: string, offset: number): number {
  return offset - lineStartOf(source, offset);
}
