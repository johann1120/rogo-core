// The one locator grammar (_plans/one-citation-reader-and-shared-helpers.md, 3.1): what file, and
// what place in it, a citation names. It replaces the ten parsers that read the same text
// differently (`parseCitation`, `parseQuoteLine`, `parseNamedTest`, `evidencePathOf`,
// `fileOfAnchor`, …), so the gate and the judge cannot disagree on what was cited.
//
//   path                       src/a.ts            README.md         src/feature/
//   path:line[-end]            src/a.ts:12         src/a.ts:12-20    src/a.ts:12–20   src/a.ts:L12
//   path#Section               docs/x.md#Install   phases.yaml#P1.S5 design.md#Outer > Inner
//   path#Lline                 src/a.ts#L12        (a line, not a section named "L12")
//   path — name                src/a.spec.ts — stops    src/a.spec.ts—stops    src/a.ts - name
//   path:line — quote          src/a.ts:12 — const x = 1
//   a bare name                stops on the third turn   outer > stops
//   claim:id                   claim:k3            claim:k3 — the retry stops
//   claim:producer/id          claim:detailed_design/k3
//
// A claim locator (verified-review-cycle 1.4) names a claim a delivery states, not a file: `claim:`
// (any case) opens it, then the claim's id — this delivery's own — or its producer's activity type,
// a `/` and the id — an upstream delivery's. Producer and id are each a letter then letters,
// digits, `_`, `-` or `.`, and are lower-cased; the token runs to the first whitespace, `#`, `:`,
// em or en dash, and a dash separator's text after it is its `name` (a hint). Words after it with
// no dash before them are ignored. Whole in backticks (`` `claim:k3` ``) it reads the same. A
// `claim:` followed by anything else (`claim:12`, `claim:`) is read as any other text.
//
// The path ends at the first `#`, the first `:` a line follows, the first em or en dash (spaces
// optional), or the first `-`/`--` with whitespace on both sides. Everything after `#` is the
// section, dashes included. The path goes through `normalizeRepoPath`; one that is not a repo path
// (absolute, a drive, `..`) is kept as `outside`, so the lookup can name it. Pure: no I/O, and no
// view of what exists — `lookup` decides that.

import { collapseWhitespace, normalizeRepoPath } from '@rogo/api-schemas/primitives';

import type {
  ClaimLocator,
  ClaimName,
  Locator,
  PathLocator,
  PathlessLocator,
  StructuredCitation,
} from './types.js';

// A whole locator in one pair of backticks, as a model echoes a code-formatted one.
const CODE_SPAN_RE = /^`([^`]+)`$/;
// A hyphen separator: one or two, with whitespace on both sides.
const HYPHEN_SEPARATOR_RE = /^\s--?\s/;
const WHITESPACE_RE = /\s/;
const DIGIT_RE = /\d/;
const EXTENSION_RE = /\.[A-Za-z0-9]+$/;
const EM_DASH = '—';
const EN_DASH = '–';
// What opens a claim locator, compared lower-cased; one part of its token (a producer, an id).
const CLAIM_PREFIX = 'claim:';
const CLAIM_PART_RE = /^[a-z][\w.-]*$/i;

// One pair of wrapping quotes or backticks, opening → closing.
const CLOSING: ReadonlyMap<string, string> = new Map([
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['“', '”'],
  ['‘', '’'],
]);
const ELLIPSES = ['…', '...'] as const;

// A line after `:` — `12`, `L12`, `12-20`, `12–20`, `12:4` — and after `#` — `L12`, `L12-L20`.
const AFTER_COLON: LineForm = { prefix: 'optional', rangeDashes: ['-', EN_DASH], column: true };
const AFTER_HASH: LineForm = { prefix: 'required', rangeDashes: ['-'], column: false };

interface LineForm {
  // Whether the line opens with `L` (either case).
  readonly prefix: 'optional' | 'required';
  // The dashes that open a range's end.
  readonly rangeDashes: readonly string[];
  // Whether a `:column` may follow.
  readonly column: boolean;
}

interface LineSpec {
  readonly line: number;
  readonly lineEnd?: number;
  // The index after the line's text.
  readonly end: number;
}

type Mode = 'fragment' | 'line' | 'name' | 'end';

interface PathEnd {
  readonly mode: Mode;
  readonly at: number;
  // The line after the `:`, in `line` mode.
  readonly line?: LineSpec;
}

/**
 * What `text` cites: a repo path and the place in it, or no path — a bare name, a path-less
 * `#P2.S3` or `:12`, or a path outside the repo (`outside`). Never throws; any text is a locator.
 *
 * - Trimmed first; a whole locator in one pair of backticks is unwrapped, and so is a path in
 *   backticks of its own before a `#`, a line or a dash (`` `src/a.ts`:12 ``).
 * - The path ends at the first `#` (a section — everything after it, whole — or `#L12`, a line),
 *   the first `:` a line follows (`:12`, `:L12`, `:12-20`, `:12–20`, `:12:4`, ending the text or
 *   followed by whitespace or a dash), the first em or en dash after its first character (spaces
 *   optional), or the first ` - ` / ` -- ` with whitespace on both sides. Its text is trimmed.
 * - After a line, or after the path, a dash separator's text is the `name` (whitespace collapsed,
 *   one pair of wrapping quotes taken off); after a line it is also the `quote` (leading and
 *   trailing ellipses taken off too). Words after a line with no dash before them are ignored.
 * - A head is a path when it has no whitespace, or has a `/` and ends in an extension. A spaced
 *   head before a dash is retried up to the first `#` or line (`docs/Phase 1 - Setup.md`).
 *   Otherwise the whole text is a bare name: `{ path: null, name }`.
 * - An empty head (`#P2.S3`, `:12`) gives `{ path: null }` with the section, line or name.
 * - A head `normalizeRepoPath` refuses gives `{ path: null, outside: head }` with its line and
 *   section.
 * - A path with no `/` and no extension is `bare` (`LICENSE`, `AcpSession#close`): a `name_test`
 *   lookup reads it as a test name.
 * - `lineEnd` is kept only when it is at least `line`.
 */
export function parseLocator(text: string): Locator {
  const raw = text;
  const trimmed = text.trim();
  const s = CODE_SPAN_RE.exec(trimmed)?.[1]?.trim() ?? trimmed;
  const claim = claimLocatorOf(raw, s);
  if (claim !== null) return claim;
  const { end, head } = headOf(s);
  const parts = partsAfter(s, end);
  if (head === '') {
    return pathless(raw, {
      line: parts.line,
      lineEnd: parts.lineEnd,
      section: parts.section,
      name: parts.tail === null ? undefined : unwrap(parts.tail),
    });
  }
  if (!isPathy(head)) return pathless(raw, { name: unwrap(s) });

  const path = normalizeRepoPath(head);
  if (path === null) {
    return pathless(raw, {
      outside: head,
      line: parts.line,
      lineEnd: parts.lineEnd,
      section: parts.section,
    });
  }
  const name = parts.tail === null ? '' : unwrap(parts.tail);
  const quote = parts.tail === null || parts.line === undefined ? '' : unquote(parts.tail);
  return withDefined<PathLocator>({
    raw,
    path,
    line: parts.line,
    lineEnd: parts.lineEnd,
    section: parts.section,
    name: name === '' ? undefined : name,
    quote: quote === '' ? undefined : quote,
    bare: !head.includes('/') && !EXTENSION_RE.test(head) ? true : undefined,
  });
}

/**
 * A locator for a citation a payload states as fields — a design's `{ path, line, symbol }`, a run
 * analysis's file — so it never goes through text. The path goes through `normalizeRepoPath`; one
 * it refuses gives `{ path: null, outside: path }` with the line. `symbol` is set only here. `raw`
 * is the `path` or `path:line` form, for messages.
 */
export function structuredLocator(citation: StructuredCitation): Locator {
  const { line, symbol } = citation;
  const raw = line === undefined ? citation.path : `${citation.path}:${String(line)}`;
  const path = normalizeRepoPath(citation.path);
  if (path === null) return pathless(raw, { outside: citation.path.trim(), line });
  return withDefined<PathLocator>({ raw, path, line, symbol });
}

// A claim locator (`claim:k3`, `claim:detailed_design/k3`, in backticks of its own or not); null
// when `s` is not one. Its token ends at the first whitespace, `#`, `:`, em or en dash; in
// backticks, at the closing one, which must end the text or come before a dash separator.
function claimLocatorOf(raw: string, s: string): ClaimLocator | null {
  const spanned = s.startsWith('`');
  const close = spanned ? s.indexOf('`', 1) : claimTokenEnd(s);
  if (close <= (spanned ? 1 : 0)) return null;
  const token = spanned ? s.slice(1, close).trim() : s.slice(0, close);
  const claim = claimNameOf(token);
  if (claim === null) return null;
  const rest = s.slice(spanned ? close + 1 : close);
  const tail = afterSeparator(rest);
  if (spanned && tail === null && rest.trim() !== '') return null;
  const name = tail === null ? '' : unwrap(tail);
  return { raw, path: null, claim, ...(name !== '' && { name }) };
}

// Where a claim's token ends in `s`: the first whitespace, `#`, `:` after the prefix, em or en
// dash; `s.length` when nothing ends it.
function claimTokenEnd(s: string): number {
  for (let index = CLAIM_PREFIX.length; index < s.length; index += 1) {
    const char = s.charAt(index);
    if (WHITESPACE_RE.test(char) || char === '#' || char === ':') return index;
    if (char === EM_DASH || char === EN_DASH || char === '`') return index;
  }
  return s.length;
}

// The claim a `claim:` token names: `claim:<id>` or `claim:<producer>/<id>`, lower-cased; null
// when it is not one.
function claimNameOf(token: string): ClaimName | null {
  if (token.slice(0, CLAIM_PREFIX.length).toLowerCase() !== CLAIM_PREFIX) return null;
  const parts = token.slice(CLAIM_PREFIX.length).toLowerCase().split('/');
  if (!parts.every((part) => CLAIM_PART_RE.test(part))) return null;
  const [first, second] = parts;
  if (first === undefined || parts.length > 2) return null;
  return second === undefined ? { id: first } : { producer: first, id: second };
}

// Where the path ends in `s`, and its text. A path in backticks of its own is read inside them
// (`codeSpanHead`). A spaced name before a dash is no path: the path may run past the dash, up to a
// `#` or a line (`docs/Phase 1 - Setup.md#Install`).
function headOf(s: string): { end: PathEnd; head: string } {
  const spanned = codeSpanHead(s);
  if (spanned !== null) return spanned;
  const end = pathEndOf(s, true);
  const head = s.slice(0, end.at).trim();
  if (end.mode !== 'name' || head === '' || isPathy(head)) return { end, head };
  const wider = pathEndOf(s, false);
  const widerHead = s.slice(0, wider.at).trim();
  return isPathy(widerHead) ? { end: wider, head: widerHead } : { end, head };
}

// A path in one pair of backticks that open the text — `` `src/a.ts`:12 ``, `` `docs/x.md`#Install ``,
// `` `src/a.ts` — x ``, as models write them: the text inside them, and where the path ends after
// the closing backtick. Null unless the span is followed by the end of the text or, after optional
// whitespace, a `#`, a line or a dash separator — so a title that only opens with code
// (`` `send` retries twice ``) is read as before.
function codeSpanHead(s: string): { end: PathEnd; head: string } | null {
  if (!s.startsWith('`')) return null;
  const close = s.indexOf('`', 1);
  if (close <= 1) return null;
  const head = s.slice(1, close).trim();
  const after = close + 1;
  if (after === s.length) return { end: { mode: 'end', at: after }, head };
  let next = after;
  while (WHITESPACE_RE.test(s.charAt(next))) next += 1;
  // A hyphen separator is found at the whitespace before it; the others where they stand.
  const end = endAt(s, after, true) ?? endAt(s, next, true);
  return end === null ? null : { end, head };
}

// Where the path ends in `s`, and why; `at` is `s.length` when nothing ends it. `dashes`: a dash
// separator ends it too.
function pathEndOf(s: string, dashes: boolean): PathEnd {
  for (let index = 0; index < s.length; index += 1) {
    const ended = endAt(s, index, dashes);
    if (ended !== null) return ended;
  }
  return { mode: 'end', at: s.length };
}

// Whether the path ends at `index`, and why; null when it runs on.
function endAt(s: string, index: number, dashes: boolean): PathEnd | null {
  const char = s.charAt(index);
  if (char === '#') return { mode: 'fragment', at: index };
  if (char === ':') {
    const line = lineAt(s, index + 1, AFTER_COLON);
    return line === null ? null : { mode: 'line', at: index, line };
  }
  if (!dashes) return null;
  if ((char === EM_DASH || char === EN_DASH) && index > 0) return { mode: 'name', at: index };
  return WHITESPACE_RE.test(char) && HYPHEN_SEPARATOR_RE.test(s.slice(index))
    ? { mode: 'name', at: index }
    : null;
}

interface Parts {
  readonly line?: number | undefined;
  readonly lineEnd?: number | undefined;
  readonly section?: string | undefined;
  // The text after a dash separator, as written; null when there is none.
  readonly tail: string | null;
}

// The line, section and name after the path's end.
function partsAfter(s: string, end: PathEnd): Parts {
  switch (end.mode) {
    case 'fragment': {
      const fragment = s.slice(end.at + 1).trim();
      const line = lineAt(fragment, 0, AFTER_HASH);
      if (line !== null)
        return { ...lineFields(line), tail: afterSeparator(fragment.slice(line.end)) };
      return { section: fragment === '' ? undefined : fragment, tail: null };
    }
    case 'line': {
      const line = end.line;
      if (line === undefined) return { tail: null };
      return { ...lineFields(line), tail: afterSeparator(s.slice(line.end)) };
    }
    case 'name': {
      return { tail: afterSeparator(s.slice(end.at)) };
    }
    case 'end': {
      return { tail: null };
    }
  }
}

// A line of `form` at `at` in `text`: `L`, digits, a range's dash and digits, a `:column`, as the
// form allows. It must end the text, or be followed by whitespace or an em or en dash; null
// otherwise. Scanned by hand: no regular expression backtracks over a locator.
function lineAt(text: string, at: number, form: LineForm): LineSpec | null {
  const prefixed = isLinePrefix(text.charAt(at));
  if (form.prefix === 'required' && !prefixed) return null;
  const first = digitsAt(text, prefixed ? at + 1 : at);
  if (first === null) return null;
  let end = first.end;
  let lineEnd: number | undefined;
  if (form.rangeDashes.includes(text.charAt(end))) {
    const from = isLinePrefix(text.charAt(end + 1)) ? end + 2 : end + 1;
    const last = digitsAt(text, from);
    if (last !== null) {
      lineEnd = last.value;
      end = last.end;
    }
  }
  if (form.column && text.charAt(end) === ':') {
    const column = digitsAt(text, end + 1);
    if (column !== null) end = column.end;
  }
  const next = text.charAt(end);
  const ends = next === '' || WHITESPACE_RE.test(next) || next === EM_DASH || next === EN_DASH;
  if (!ends) return null;
  return lineEnd === undefined ? { line: first.value, end } : { line: first.value, lineEnd, end };
}

function isLinePrefix(char: string): boolean {
  return char === 'L' || char === 'l';
}

// The run of digits at `at`: its value and the index after it; null when there is none.
function digitsAt(text: string, at: number): { value: number; end: number } | null {
  let end = at;
  while (DIGIT_RE.test(text.charAt(end))) end += 1;
  return end === at ? null : { value: Number.parseInt(text.slice(at, end), 10), end };
}

function lineFields(spec: LineSpec): { line: number; lineEnd?: number } {
  const { line, lineEnd } = spec;
  return lineEnd !== undefined && lineEnd >= line ? { line, lineEnd } : { line };
}

// The text after a separator at the start of `text`; null when there is none. An em or en dash
// separates with or without spaces; a hyphen (or two) only with whitespace on each side.
// (`evidence-checks.ts` `afterSeparator`, as it is; that copy goes in Phase 4.)
function afterSeparator(text: string): string | null {
  const trimmed = text.trimStart();
  if (trimmed.startsWith(EM_DASH) || trimmed.startsWith(EN_DASH)) return trimmed.slice(1);
  if (trimmed.length === text.length) return null;
  let hyphens = 0;
  if (trimmed.startsWith('--')) hyphens = 2;
  else if (trimmed.startsWith('-')) hyphens = 1;
  const after = trimmed.slice(hyphens);
  return hyphens > 0 && after.trimStart().length < after.length ? after : null;
}

// A head that can be a path: no whitespace, or a `/` and an extension (`docs/Phase 1 - Setup.md`).
function isPathy(head: string): boolean {
  if (head === '') return false;
  if (!WHITESPACE_RE.test(head)) return true;
  return head.includes('/') && EXTENSION_RE.test(head);
}

/**
 * A name as a locator holds it: whitespace collapsed (`collapseWhitespace`), then one pair of
 * wrapping quotes or backticks (`"…"`, `'…'`, `` `…` ``, `“…”`, `‘…’`) taken off, and collapsed
 * again. `"works"` gives `works`; `rejects — when sent twice` stays whole. A `name_test` lookup
 * reads a `bare` locator as the test name `unwrap(raw)`.
 */
export function unwrap(text: string): string {
  const collapsed = collapseWhitespace(text);
  const close = CLOSING.get(collapsed.charAt(0));
  return collapsed.length >= 2 && close !== undefined && collapsed.endsWith(close)
    ? collapseWhitespace(collapsed.slice(1, -1))
    : collapsed;
}

// A quote as compared: `unwrap`, then a leading and a trailing ellipsis taken off.
function unquote(text: string): string {
  let quote = unwrap(text);
  for (const ellipsis of ELLIPSES) {
    if (quote.startsWith(ellipsis)) quote = quote.slice(ellipsis.length).trimStart();
    if (quote.endsWith(ellipsis)) quote = quote.slice(0, -ellipsis.length).trimEnd();
  }
  return quote;
}

// `T` with every field also allowed to be undefined: what `withDefined` takes.
type Loose<T> = { [K in keyof T]: T[K] | undefined };

function pathless(
  raw: string,
  fields: Loose<Omit<PathlessLocator, 'raw' | 'path'>>,
): PathlessLocator {
  const name = fields.name === '' ? undefined : fields.name;
  return withDefined<PathlessLocator>({ ...fields, raw, path: null, name });
}

// `value` without its undefined fields, so a locator holds only what it names (and compares equal
// to a literal with only those keys).
function withDefined<T extends object>(value: Loose<T>): T {
  return Object.fromEntries(Object.entries(value).filter(([, field]) => field !== undefined)) as T;
}
