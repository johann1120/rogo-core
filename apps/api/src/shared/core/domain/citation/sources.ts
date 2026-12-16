// Whether what a locator names is there (_plans/one-citation-reader-and-shared-helpers.md, 3.2):
// one lookup order and one set of answers, so the gate, the judge, attestation and the design
// rules cannot disagree on whether a citation resolves. Synchronous over bytes already read — the
// ledger's rules are synchronous — and pure: an async caller first asks `pathsToRead` what to read,
// reads it in batches under its cap, and hands the reads in as `contents` (`sourceEntryOf`).
//
// `lookup` answers one of three:
//   found: true    the locator names something there — a file or a directory, and the place in it
//                  (a section, a line, a test, a symbol) when it names one;
//   found: false   the doer's miss — no such file, no such section, a line past the end, no test or
//                  symbol of that name. Telling the doer once is right: only they can fix it;
//   found: null    not checked — the bytes are not held (not read, oversized, a link out of the
//                  tree, a read that failed, a read cap), there is no listing, or a test cannot be
//                  told there yet. Never a denial: "we did not look" is not evidence either way.
//
// Where a path is looked for, in order: a commit's files alone (`atCommit`, run-analysis); the
// files the submission writes; the bytes already read; the paths the submission removes; the
// worktree's typed listing (3.7). A bare test name (`name_test` with no path) is searched in the
// test files under the answering document's scope. A claim locator (`claim:k3`,
// verified-review-cycle 1.4) is looked for in the claim catalogue alone (`sources.claims`), never
// on disk: found, the doer's `no_claim`, or — with no catalogue handed in — `no_claims`, not
// checked.

import { normalizeRepoPath, splitLines } from '@rogo/api-schemas/primitives';

import { claimKey, isClaimLocator } from './claims.js';
import { unwrap } from './locator.js';
import { matchName, matchSection, sectionsOf } from './sections.js';
import { findSymbol } from './symbols.js';
import {
  declaredTest,
  GENERATED_NAME_RE,
  noTitleReader,
  type TestTitle,
  testFilesIn,
  testTitlesOf,
} from './test-titles.js';
import { enclosingDeclaration, scriptOf } from './ts-declarations.js';
import type {
  CitationSources,
  ClaimLocator,
  CommitFiles,
  Found,
  Listing,
  Locator,
  LookupOptions,
  LookupResult,
  MatchPlace,
  Missing,
  PathLocator,
  PathlessLocator,
  SourceEntry,
  Unchecked,
  UncheckedWhy,
  UnreadWhy,
  WrittenFile,
} from './types.js';

/** One lookup an async caller will make: the locator, and what the lookup must establish. */
export interface LookupRequest extends LookupOptions {
  readonly locator: Locator;
}

/** How many paths an async caller reads at once (`pathsToRead`); its per-call read cap. */
export interface ReadBatchOptions {
  readonly cap: number;
}

/**
 * What a worktree read gave for one path — structurally `WorktreeFileRead`
 * (`change-requests/core/structured-contract/worktree-read.ts`), which the reader may not import.
 * `content` is the file's text, or null with `notChecked` saying why; a directory is `not_a_file`
 * with its `entries` (and `total` when they are cut).
 */
export interface FileRead {
  readonly content: string | null;
  readonly notChecked?: string;
  readonly entries?: readonly string[];
  readonly total?: number;
}

// A worktree read's reason → why the reader holds no bytes. `not_a_file` without entries (a
// socket, a FIFO, a directory whose listing failed) has no bytes either.
const UNREAD_WHY_OF: ReadonlyMap<string, UnreadWhy> = new Map([
  ['absent', 'absent'],
  ['oversized', 'oversized'],
  ['outside_worktree', 'outside_worktree'],
  ['unreadable', 'unreadable'],
  ['over_file_cap', 'cap'],
]);

/**
 * A worktree read as the reader holds it (design §3.4): the file's text; a directory with its
 * entries; or unread — `absent` (nothing is there, the doer's), `oversized`, `outside_worktree`,
 * `cap` (`over_file_cap`) or `unreadable` (any other reason, `not_a_file` without entries among
 * them).
 */
export function sourceEntryOf(read: FileRead): SourceEntry {
  if (read.content !== null) return { kind: 'file', content: read.content };
  if (read.notChecked === 'not_a_file' && read.entries !== undefined) {
    return {
      kind: 'directory',
      entries: read.entries,
      ...(read.total !== undefined && { total: read.total }),
    };
  }
  const why = read.notChecked === undefined ? undefined : UNREAD_WHY_OF.get(read.notChecked);
  return { kind: 'unread', why: why ?? 'unreadable' };
}

/**
 * Whether what `locator` names is there, over `sources` alone (see the header for the order). Never
 * throws, never reads.
 *
 * - `name_test` reads a `bare` path (`works`, `rejects — when sent twice`) as the test name its
 *   whole text is, and a test name with no path is searched in the test files under
 *   `options.scope`, in `workFiles` or else the listing's files (with the written files added and
 *   the removed taken out).
 * - A claim locator (`claim:k3`, `claim:detailed_design/k3`) is found in `sources.claims` by its
 *   key (`claimKey`) — `kind: 'claim'`, its `path` the document the claim renders in — or is the
 *   doer's `no_claim`; with no catalogue it is not checked (`no_claims`). Under `name_test` it is
 *   read as the test name its text spells.
 * - A path outside the repo (`/etc/x`, `C:\x`, `../x`) and a path-less locator that is not a test
 *   name are the doer's `no_file`.
 * - With `need: 'path'` only existence is asked. Otherwise the place the locator names is looked
 *   for, first that applies: a `name_test` name (required: a test declaration of exactly that
 *   title); a `#section` (`sectionsOf` + `matchSection`, or a written file's declared `sections`
 *   when its content is absent); a `:line` (by `splitLines`); a structured `symbol` (`findSymbol`,
 *   required); a dash `name` for any other kind (`findSymbol`, a hint: placed when found, never a
 *   miss). With `need: 'excerpt'` the file's bytes or the directory's entries must be held too.
 * - A named test that is not there is the doer's only where the work's code exists
 *   (`codeExists`); before that it is `test_not_written`, and so is a test file that is not there.
 *   A test file in a language with no title reader (`noTitleReader`: Python, Go, Ruby) is
 *   `no_title_reader` — cited by path, or searched for a bare name found nowhere else.
 */
export function lookup(
  locator: Locator,
  sources: CitationSources,
  options: LookupOptions,
): LookupResult {
  const loc = asTestName(locator, options);
  if (isClaimLocator(loc)) return claimLookup(loc, sources);
  if (loc.path === null) return pathlessLookup(loc, sources, options);
  const at = existenceOf(loc.path, sources, options);
  if (!('unreadWhy' in at)) return at;
  if (options.need === 'path') return at.found;
  const placed = placeOf(loc, at, options);
  if (placed.found !== true || options.need !== 'excerpt') return placed;
  return placed.content === undefined && placed.entries === undefined
    ? unchecked(at.unreadWhy, loc.path)
    : placed;
}

/**
 * What an async caller must read before `lookup` can answer `requests` over `sources`, cut into
 * batches of at most `cap` paths (a `cap` below 1 is 1): every path whose bytes or whose existence
 * a lookup would need, in request order, each once, leaving out what `contents` already holds and
 * written files that carry their content. The caller reads every batch, so a path past the cap is
 * read in a later batch, never left unreadable (decision 6).
 *
 * - Bytes: `need: 'excerpt'`, or `need: 'place'` with a section, a line, a symbol or a `name_test`
 *   name — not a section of a written file whose declared `sections` answer it, nor a section or
 *   line of a directory the listing knows.
 * - Existence: a path not written whose listing is null or absent, that the listing does not have
 *   (under an unwalked directory or a link among them), that it lists as a symlink, or that the
 *   submission removes.
 * - A `name_test` name with no path: the test files under the scope (`testFilesIn`) that have a
 *   title reader.
 * - Nothing for evidence `none` (nothing of it is checked, D2i), for a commit's files, for a path
 *   outside the repo, for the root, or for a claim locator (its catalogue is data, never read).
 */
export function pathsToRead(
  requests: readonly LookupRequest[],
  sources: CitationSources,
  options: ReadBatchOptions,
): string[][] {
  const wanted: string[] = [];
  const seen = new Set<string>();
  for (const request of requests) {
    for (const path of readsOf(request, sources)) {
      if (seen.has(path)) continue;
      seen.add(path);
      if (!held(path, sources)) wanted.push(path);
    }
  }
  const size = Math.max(1, Math.floor(options.cap));
  const batches: string[][] = [];
  for (let start = 0; start < wanted.length; start += size) {
    batches.push(wanted.slice(start, start + size));
  }
  return batches;
}

// ── existence ────────────────────────────────────────────────────────────────

// A path that is there, before its place is looked for.
interface Existing {
  // Without a place.
  readonly found: Found;
  // Why `found.content` is absent, when it is: what a place or an excerpt that needs the bytes
  // answers.
  readonly unreadWhy: UncheckedWhy;
  // A written file's declared sections, read when its content is absent.
  readonly sections?: readonly string[];
}

// `name_test` reads a bare path as the bare test name its whole text is — and a claim locator too:
// a claim is no test, so it is searched for as the name it spells, as before claims (found
// nowhere, a missing test where the work's code exists).
function asTestName(locator: Locator, options: LookupOptions): Locator {
  if (options.evidenceKind === 'name_test' && isClaimLocator(locator)) {
    const name = unwrap(locator.raw);
    return name === '' ? { raw: locator.raw, path: null } : { raw: locator.raw, path: null, name };
  }
  if (options.evidenceKind !== 'name_test' || locator.path === null || locator.bare !== true) {
    return locator;
  }
  const name = unwrap(locator.raw);
  return name === '' ? { raw: locator.raw, path: null } : { raw: locator.raw, path: null, name };
}

function existenceOf(
  path: string,
  sources: CitationSources,
  options: LookupOptions,
): Existing | Missing | Unchecked {
  if (sources.atCommit !== undefined) return inCommit(path, sources.atCommit, options);
  const entry = entryAt(path, sources.contents);
  const written = writtenAt(path, sources.written);
  if (written !== undefined) return writtenExisting(path, written, entry);
  if (entry !== undefined) {
    switch (entry.kind) {
      case 'file': {
        return existing({ path, via: 'contents', content: entry.content });
      }
      case 'directory': {
        return existing({ path, via: 'contents', entries: entry.entries, total: entry.total });
      }
      case 'unread': {
        return entry.why === 'absent' ? noFile(path, options) : unchecked(entry.why, path);
      }
    }
  }
  if (removedHas(path, sources.removed)) return noFile(path, options);
  return inListing(path, sources.listing, options);
}

// A written file is there; its bytes are its own content, else what was read at its path.
function writtenExisting(path: string, written: WrittenFile, entry: SourceEntry | undefined) {
  if (written.content !== undefined) {
    return existing({ path, via: 'written', content: written.content });
  }
  const read = entry?.kind === 'file' ? entry.content : undefined;
  return {
    found: fileFound({ path, via: 'written', content: read }),
    unreadWhy: unreadWhyOf(entry),
    ...(written.sections !== undefined && { sections: written.sections }),
  };
}

function inCommit(path: string, commit: CommitFiles, options: LookupOptions) {
  if (commit.files === null) return unchecked('no_snapshot', path);
  if (path !== '' && commit.files.has(path)) return existing({ path, via: 'commit' });
  const children = childrenIn(path, commit.files);
  return children === null
    ? noFile(path, options)
    : existing({ path, via: 'commit', entries: children, directory: true });
}

function inListing(
  path: string,
  listing: Listing | null | undefined,
  options: LookupOptions,
): Existing | Missing | Unchecked {
  if (listing == null) return unchecked('no_snapshot', path);
  const entries = (): readonly string[] | undefined =>
    options.need === 'excerpt' ? listedChildren(path, listing) : undefined;
  if (path === '') return existing({ path, via: 'listing', entries: entries(), directory: true });
  const ancestor = unknownAncestor(path, listing);
  if (ancestor !== null) return unchecked(ancestor, path);
  switch (listing.entries.get(path)) {
    case 'file': {
      return existing({ path, via: 'listing' });
    }
    case 'directory': {
      return existing({ path, via: 'listing', entries: entries(), directory: true });
    }
    case 'symlink':
    case 'other': {
      // A link is not followed, and neither has bytes to read off the listing: there for a path
      // asked about, not read for anything more.
      return options.need === 'path'
        ? existing({ path, via: 'listing' })
        : unchecked('not_read', path);
    }
    case undefined: {
      return noFile(path, options);
    }
  }
}

// Why the listing cannot tell about `path`: an ancestor it did not walk (a skipped or unread
// directory) or a link it did not follow. Null when every ancestor was walked.
function unknownAncestor(path: string, listing: Listing): 'no_snapshot' | 'not_read' | null {
  const segments = path.split('/');
  for (let length = 1; length < segments.length; length += 1) {
    const ancestor = segments.slice(0, length).join('/');
    if (listing.unwalked.has(ancestor)) return 'no_snapshot';
    if (listing.entries.get(ancestor) === 'symlink') return 'not_read';
  }
  return null;
}

// ── place ────────────────────────────────────────────────────────────────────

function placeOf(loc: PathLocator, at: Existing, options: LookupOptions): LookupResult {
  if (options.evidenceKind === 'name_test') return testPlaceOf(loc, at, options);
  if (loc.section !== undefined) return sectionPlaceOf(loc.path, loc.section, at);
  if (loc.line !== undefined) return linePlaceOf(loc, at);
  if (loc.symbol !== undefined) return symbolPlaceOf(loc.path, loc.symbol, at);
  const { found } = at;
  if (loc.name === undefined || found.content === undefined) return found;
  // A name after a dash, for a kind that names no test: a hint where to look, never a miss.
  const hit = findSymbol(loc.path, found.content, loc.name);
  return hit === null ? found : { ...found, place: matchPlace('name', hit) };
}

function sectionPlaceOf(path: string, section: string, at: Existing): LookupResult {
  const { found } = at;
  if (found.kind === 'directory') return noSection(path, section, { sections: [] });
  if (found.content !== undefined) {
    const match = matchSection(section, sectionsOf(path, found.content));
    if ('section' in match) return { ...found, place: { how: 'section', section: match.section } };
    if ('missing' in match) return noSection(path, section, { sections: match.missing });
    const ambiguous = match.ambiguous.map((one) => ({ name: one.name, line: one.startLine }));
    return noSection(path, section, { ambiguous });
  }
  if (at.sections === undefined) return unchecked(at.unreadWhy, path);
  // A written file with no content: its declared names, with no lines to place one at.
  const match = matchName(section, at.sections);
  if ('name' in match) return found;
  return noSection(path, section, {
    sections: 'missing' in match ? match.missing : match.ambiguous,
  });
}

function linePlaceOf(loc: PathLocator, at: Existing): LookupResult {
  const { found } = at;
  const line = loc.line ?? 0;
  if (found.kind === 'directory') return linePastEnd(loc.path, line, 0);
  if (found.content === undefined) return unchecked(at.unreadWhy, loc.path);
  const lineCount = splitLines(found.content).length;
  if (line < 1 || line > lineCount) return linePastEnd(loc.path, line, lineCount);
  return {
    ...found,
    place: { how: 'line', line, lineEnd: Math.min(loc.lineEnd ?? line, lineCount) },
  };
}

function symbolPlaceOf(path: string, symbol: string, at: Existing): LookupResult {
  const { found } = at;
  if (found.kind === 'file' && found.content === undefined) return unchecked(at.unreadWhy, path);
  const hit = found.content === undefined ? null : findSymbol(path, found.content, symbol);
  if (hit === null) return { found: false, why: 'name_not_found', path, symbol };
  return { ...found, place: matchPlace('symbol', hit) };
}

// A `name_test` locator with a path: a test of exactly its name, declared in that file. A test file
// that is there in a language with no title reader (`noTitleReader`) is not checked.
function testPlaceOf(loc: PathLocator, at: Existing, options: LookupOptions): LookupResult {
  const { found } = at;
  const name = loc.name;
  if (name !== undefined && GENERATED_NAME_RE.test(name)) {
    return unchecked('title_generated', loc.path);
  }
  if (found.kind === 'file' && noTitleReader(loc.path)) {
    return unchecked('no_title_reader', loc.path);
  }
  if (found.kind === 'file' && found.content === undefined) {
    return unchecked(at.unreadWhy, loc.path);
  }
  const declared =
    found.content === undefined
      ? { tests: [], suites: [], generated: 0 }
      : testTitlesOf(found.content);
  const test = name === undefined ? null : declaredTest(declared, name);
  if (test !== null && found.content !== undefined) {
    return { ...found, place: testPlace(loc.path, found.content, test) };
  }
  if (declared.generated > 0) return unchecked('title_generated', loc.path);
  if (options.codeExists !== true) return unchecked('test_not_written', loc.path);
  return {
    found: false,
    why: 'name_not_found',
    path: loc.path,
    ...(name !== undefined && { name }),
    searched: [loc.path],
    titles: declared.tests.map((one) => one.title),
  };
}

// ── a claim ──────────────────────────────────────────────────────────────────

// A claim locator, in the catalogue alone: found, with the claim and the document it renders in;
// else the doer's `no_claim`, with every key it may cite; no catalogue: not checked.
function claimLookup(loc: ClaimLocator, sources: CitationSources): LookupResult {
  const catalogue = sources.claims;
  if (catalogue === undefined) return unchecked('no_claims', null);
  const key = claimKey(loc.claim);
  const claim = catalogue.get(key);
  if (claim === undefined) {
    return {
      found: false,
      why: 'no_claim',
      path: null,
      claim: key,
      known: [...catalogue.keys()].toSorted(byCodeUnit),
    };
  }
  return { found: true, kind: 'claim', path: claim.rendered.path, via: 'claims', claim };
}

// ── a test name with no path ─────────────────────────────────────────────────

function pathlessLookup(
  loc: PathlessLocator,
  sources: CitationSources,
  options: LookupOptions,
): LookupResult {
  if (loc.outside !== undefined) {
    return { found: false, why: 'no_file', path: null, outside: loc.outside };
  }
  if (options.evidenceKind === 'name_test' && loc.name !== undefined) {
    return searchTest(loc.name, sources, options);
  }
  return { found: false, why: 'no_file', path: null };
}

// The test files under the scope, searched in path order for a test of exactly `name`. A test file
// with no title reader is not read; one among them makes a name found nowhere not checked.
function searchTest(name: string, sources: CitationSources, options: LookupOptions): LookupResult {
  if (GENERATED_NAME_RE.test(name)) return unchecked('title_generated', null);
  const files = searchableFiles(sources);
  if (files === null) return unchecked('no_snapshot', null);
  const tests = options.scope === undefined ? [] : testFilesIn(options.scope, files);
  if (tests.length === 0) return unchecked('no_test_files', null);
  const readable = tests.filter((file) => !noTitleReader(file));
  const titles: string[] = [];
  let generated = false;
  let unread: UncheckedWhy | null = null;
  for (const file of readable) {
    const bytes = bytesAt(file, sources);
    // A file that reads absent is not there: it declares nothing.
    if (bytes.content === undefined) {
      if (bytes.why !== 'absent') unread ??= bytes.why;
      continue;
    }
    const declared = testTitlesOf(bytes.content);
    const test = declaredTest(declared, name);
    if (test !== null) {
      return {
        found: true,
        kind: 'file',
        path: file,
        via: bytes.via,
        content: bytes.content,
        place: testPlace(file, bytes.content, test),
      };
    }
    generated ||= declared.generated > 0;
    titles.push(...declared.tests.map((one) => one.title));
  }
  const untold = cannotTellWhy(generated, readable.length < tests.length, unread);
  if (untold !== null) return unchecked(untold, null);
  if (options.codeExists !== true) return unchecked('test_not_written', null);
  return { found: false, why: 'name_not_found', path: null, name, searched: tests, titles };
}

// Why a name no file searched declares cannot be told missing, first that applies: a searched file
// declares a generated title, a test file in scope has no title reader, a file could not be read.
// Null: every test file in scope was read and declares only titles the code reads.
function cannotTellWhy(
  generated: boolean,
  noTitleReaderInScope: boolean,
  unread: UncheckedWhy | null,
): UncheckedWhy | null {
  if (generated) return 'title_generated';
  if (noTitleReaderInScope) return 'no_title_reader';
  return unread;
}

// Where a bare test name is searched: the work's files, else the listing's files with the
// submission's written files added and its removed taken out. Null: neither could be taken.
function searchableFiles(sources: CitationSources): ReadonlySet<string> | null {
  if (sources.workFiles !== undefined) return sources.workFiles;
  const listing = sources.listing;
  if (listing == null) return null;
  const files = new Set<string>();
  for (const [path, kind] of listing.entries) if (kind === 'file') files.add(path);
  for (const file of sources.written ?? []) {
    const path = normalizeRepoPath(file.path);
    if (path !== null && path !== '') files.add(path);
  }
  for (const path of files) if (removedHas(path, sources.removed)) files.delete(path);
  return files;
}

// A test file's bytes: a written file's own content, else what was read.
function bytesAt(
  path: string,
  sources: CitationSources,
):
  | { content: string; via: 'written' | 'contents' }
  | { content?: undefined; why: UncheckedWhy | 'absent' } {
  const written = writtenAt(path, sources.written)?.content;
  if (written !== undefined) return { content: written, via: 'written' };
  const entry = entryAt(path, sources.contents);
  if (entry?.kind === 'file') return { content: entry.content, via: 'contents' };
  if (entry?.kind === 'unread' && entry.why === 'absent') return { why: 'absent' };
  return { why: unreadWhyOf(entry) };
}

// ── what a lookup reads ──────────────────────────────────────────────────────

// The paths one request's lookup would need read: its bytes, its existence, or the test files a
// bare test name is searched in.
function readsOf(request: LookupRequest, sources: CitationSources): readonly string[] {
  if (request.evidenceKind === 'none' || sources.atCommit !== undefined) return [];
  const loc = asTestName(request.locator, request);
  if (loc.path === null) {
    if (request.evidenceKind !== 'name_test' || loc.name === undefined) return [];
    if (GENERATED_NAME_RE.test(loc.name) || request.scope === undefined) return [];
    const files = searchableFiles(sources);
    return files === null
      ? []
      : testFilesIn(request.scope, files).filter((file) => !noTitleReader(file));
  }
  if (loc.path === '') return [];
  const written = writtenAt(loc.path, sources.written);
  if (written?.content !== undefined) return [];
  if (needsBytes(loc, request, written, sources.listing)) return [loc.path];
  if (written !== undefined || !needsExistence(loc.path, sources)) return [];
  return [loc.path];
}

function needsBytes(
  loc: PathLocator,
  request: LookupRequest,
  written: WrittenFile | undefined,
  listing: Listing | null | undefined,
): boolean {
  // A directory the listing knows answers with its children, and has no bytes.
  if (written === undefined && listing?.entries.get(loc.path) === 'directory') return false;
  if (request.need === 'excerpt') return true;
  if (request.need === 'path') return false;
  if (request.evidenceKind === 'name_test') return true;
  if (loc.section !== undefined) return written?.sections === undefined;
  return loc.line !== undefined || loc.quote !== undefined || loc.symbol !== undefined;
}

function needsExistence(path: string, sources: CitationSources): boolean {
  if (removedHas(path, sources.removed)) return true;
  const listing = sources.listing;
  if (listing == null) return true;
  if (unknownAncestor(path, listing) !== null) return true;
  const kind = listing.entries.get(path);
  return kind === undefined || kind === 'symlink';
}

// What `contents` or a written file's content already holds for `path`.
function held(path: string, sources: CitationSources): boolean {
  if (writtenAt(path, sources.written)?.content !== undefined) return true;
  return entryAt(path, sources.contents) !== undefined;
}

// ── sources ──────────────────────────────────────────────────────────────────

// What `contents` holds at `path`: its exact key, else the first key that normalises to it. A
// plain string is a file and null a read that failed.
function entryAt(path: string, contents: CitationSources['contents']): SourceEntry | undefined {
  if (contents === undefined) return undefined;
  if (contents.has(path)) return asEntry(contents.get(path));
  for (const [key, value] of contents) {
    if (normalizeRepoPath(key) === path) return asEntry(value);
  }
  return undefined;
}

function asEntry(value: SourceEntry | string | null | undefined): SourceEntry | undefined {
  if (value === undefined) return undefined;
  if (value === null) return { kind: 'unread', why: 'unreadable' };
  return typeof value === 'string' ? { kind: 'file', content: value } : value;
}

function writtenAt(path: string, written: readonly WrittenFile[] | undefined) {
  return written?.find((file) => normalizeRepoPath(file.path) === path);
}

function removedHas(path: string, removed: ReadonlySet<string> | undefined): boolean {
  if (removed === undefined) return false;
  if (removed.has(path)) return true;
  for (const one of removed) if (normalizeRepoPath(one) === path) return true;
  return false;
}

// Why the bytes at a path are not held, by what `contents` has there.
function unreadWhyOf(entry: SourceEntry | undefined): UncheckedWhy {
  if (entry?.kind !== 'unread' || entry.why === 'absent') return 'not_read';
  return entry.why;
}

// A directory's direct children in the listing, sorted, a subdirectory's ending in `/`.
function listedChildren(path: string, listing: Listing): readonly string[] {
  const prefix = path === '' ? '' : `${path}/`;
  const children: string[] = [];
  for (const [entry, kind] of listing.entries) {
    if (!entry.startsWith(prefix)) continue;
    const name = entry.slice(prefix.length);
    if (name === '' || name.includes('/')) continue;
    children.push(kind === 'directory' ? `${name}/` : name);
  }
  return children.toSorted(byCodeUnit);
}

// A directory's direct children among a commit's files, sorted, a subdirectory's ending in `/`;
// null when nothing is under it.
function childrenIn(path: string, files: ReadonlySet<string>): readonly string[] | null {
  const prefix = path === '' ? '' : `${path}/`;
  const children = new Set<string>();
  for (const file of files) {
    if (!file.startsWith(prefix) || file === prefix) continue;
    const rest = file.slice(prefix.length);
    const slash = rest.indexOf('/');
    children.add(slash === -1 ? rest : `${rest.slice(0, slash)}/`);
  }
  return children.size === 0 ? null : [...children].toSorted(byCodeUnit);
}

// ── answers ──────────────────────────────────────────────────────────────────

interface FoundFields {
  readonly path: string;
  readonly via: Found['via'];
  readonly content?: string | undefined;
  readonly entries?: readonly string[] | undefined;
  readonly total?: number | undefined;
  // A directory, though `entries` are not known.
  readonly directory?: true;
}

function existing(fields: FoundFields): Existing {
  return { found: fileFound(fields), unreadWhy: 'not_read' };
}

// A `Found` with only the fields it has, so it compares equal to a literal of them.
function fileFound(fields: FoundFields): Found {
  const directory = fields.directory === true || fields.entries !== undefined;
  return {
    found: true,
    kind: directory ? 'directory' : 'file',
    path: fields.path,
    via: fields.via,
    ...(fields.content !== undefined && { content: fields.content }),
    ...(fields.entries !== undefined && { entries: fields.entries }),
    ...(fields.total !== undefined && { total: fields.total }),
  };
}

function testPlace(path: string, content: string, test: TestTitle): MatchPlace {
  const declaration = enclosingDeclaration(scriptOf(path, content), test.line);
  return { how: 'test', line: test.line, ...(declaration !== null && { declaration }) };
}

function matchPlace(
  how: 'symbol' | 'name',
  hit: { readonly line: number; readonly declaration?: MatchPlace['declaration'] },
): MatchPlace {
  return {
    how,
    line: hit.line,
    ...(hit.declaration !== undefined && { declaration: hit.declaration }),
  };
}

// The doer's `no_file` — except a test file under `name_test` before the work's code exists,
// which is not written yet.
function noFile(path: string, options: LookupOptions): Missing | Unchecked {
  if (options.evidenceKind === 'name_test' && options.codeExists !== true) {
    return unchecked('test_not_written', path);
  }
  return { found: false, why: 'no_file', path };
}

function noSection(
  path: string,
  section: string,
  detail:
    | { sections: readonly string[] }
    | { ambiguous: readonly { name: string; line: number }[] },
): Missing {
  return { found: false, why: 'no_section', path, section, ...detail };
}

function linePastEnd(path: string, line: number, lineCount: number): Missing {
  return { found: false, why: 'line_past_end', path, line, lineCount };
}

function unchecked(why: UncheckedWhy, path: string | null): Unchecked {
  return { found: null, why, path };
}

// Code-unit order: the same on every machine, whatever its locale.
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
