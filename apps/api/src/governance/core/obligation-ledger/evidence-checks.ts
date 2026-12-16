// What code can check of a `holds` answer's evidence, against what the gate holds at submit
// (in-session-doer-validation 1.3–1.5). Pure: the reads happen before the gate runs
// (`judgedGateContext`), and arrive as data — `contents` for files on disk, a written file's own
// `content` for work the submission renders, the worktree's listing (`listing`, else the snapshot
// predicate `pathExists`), and, where the work's code exists, the work's file listing taken at
// submit (`workFiles`). What a locator names, and whether it is there, is the citation reader's
// (`parseLocator`, `lookup` — one-citation-reader-and-shared-helpers 4.1), so the gate and the judge
// cannot disagree on it; what is left here is what each evidence kind asks of what was found.
//
//   cite_file   `path:line` (`:L12`, `#L12`) — the line exists in the file. A bare `path` or
//               `path#section` has no line, and nothing here to check (the path and the section
//               are the conformance rule's own checks, through the same reader).
//   quote_line  `path:line — quoted text` — the quoted text, whitespace-normalised, is within
//               QUOTE_LINE_WINDOW lines of the cited line, so a line that moved a little still
//               passes. A locator not of that form fails: there is nothing to look for.
//   name_test   `path — test name`, or a bare test name searched in the test files under the
//               document's `paths` — a test declaration (`it(` / `test(`, with any of its members:
//               `.only`, `.skip`, `.concurrent`, …) of exactly that title exists. A `describe(`
//               names a suite, not a test: it never counts. A title the code cannot read — a
//               `.each` / `.for` table, a template literal with a substitution, any expression —
//               and a name that is itself parameterised (`%s`, `${…}`) are NOT CHECKED, as is
//               a test file in a language with no title reader (Python, Go, Ruby: 7.1).
//               A test that is not there fails only where the work's code exists
//               (`codeExists`: the developer, a code review — Phase 0 Q3); at design and plan the
//               test is not written yet, and a missing one is not checked.
//   none        nothing cited.
//
// A file whose bytes the gate does not have — not read, a read that failed, a cap reached — is
// NOT CHECKED, never "passed" and never a denial: "we did not look" is not evidence either way.
//
// A claim locator (`claim:k3`, `claim:detailed_design/k3` — verified-review-cycle 1.4) names a claim
// a delivery states, looked up in the claim catalogue the gate holds (`claims`), never on disk. It
// names no line, so a `cite_file` check has nothing to read (`no_line`; whether the claim is there
// is the conformance rule's citation check); it is no quote (`quote_malformed`), and under
// `name_test` it is read as the test name its text spells, as before claims.

import type { DocumentEvidence } from '@rogo/api-schemas';
import {
  andMore,
  collapseWhitespace,
  countOf,
  oneLine,
  splitLines,
  truncate,
} from '@rogo/api-schemas/primitives';

import type {
  CitationSources,
  ClaimCatalogue,
  Listing,
  Locator,
  LookupOptions,
  LookupResult,
  Missing,
  SourceEntry,
  UncheckedWhy,
} from '../../../shared/core/domain/citation/index.js';
import {
  isClaimLocator,
  lookup,
  parseLocator,
} from '../../../shared/core/domain/citation/index.js';
import type { DocumentScope } from '../../../shared/core/domain/citation/types.js';
import type { CitableFile } from './citable.js';

// What a test file declares, and the test files a bare name is searched in, moved to the citation
// reader (one-citation-reader-and-shared-helpers 3.2), which the gate and the judge share. Which
// files are test files is `shared/core/domain/test-files.ts` `isTestFile` (7.1).
export type { TestDeclarations } from '../../../shared/core/domain/citation/test-titles.js';
export {
  testDeclarationsOf,
  testFilesIn,
} from '../../../shared/core/domain/citation/test-titles.js';

// How far from the cited line a quote may sit and still pass: ±3 lines. A line moved by an edit
// above it still matches; a quote of somewhere else in the file does not.
export const QUOTE_LINE_WINDOW = 3;
// What a failed quote re-emits of the cited line, at most.
export const ACTUAL_LINE_MAX_CHARS = 200;

// What a bare test name is searched under: a document's `paths`, less its `excludePaths` — the
// citation reader's own (one-citation-reader-and-shared-helpers 3.2).
export type { DocumentScope } from '../../../shared/core/domain/citation/types.js';

// Where the bytes come from — the conformance and attestation rules' gate contexts satisfy it.
export interface EvidenceContents {
  // Repo-relative path → what the read at submit gave: the bytes (a plain string, or a `file`
  // entry), a directory's entries, or why there are none (`unread`; a plain null: the read failed
  // or hit a cap). A path absent from the map was not read.
  contents?: ReadonlyMap<string, SourceEntry | string | null>;
  // The files the submission writes; a `content` here wins over `contents`.
  written?: readonly CitableFile[];
  // The worktree's typed listing (one-citation-reader-and-shared-helpers 3.7), taken at submit
  // (`judgedGateContext`): what a path the gate did not read is looked up in. Null: it could not be
  // taken. Absent, or null: `pathExists` answers instead.
  listing?: Listing | null;
  // The worktree snapshot taken before the run, as a predicate: what a path is looked up in where
  // there is no listing. Null: the snapshot failed — the path is not checked.
  pathExists?: ((relPath: string) => boolean) | null;
  // The work's code exists (in-session-doer-validation Q3, Q4): put on by the submit gate for a
  // contract whose capability declares it (`codeExists` — the developer, a code review). Where it
  // is, a named test that is not there refuses a `holds`; elsewhere it is not checked.
  codeExists?: boolean;
  // The work's files as the run left it — a listing taken at submit (`.gitignore` honoured),
  // with the files the submission writes added and the ones it removes taken out; never the
  // snapshot taken before the run. Null: the listing could not be taken. Absent: not taken (a
  // bare test name is then searched in `listing`'s files).
  workFiles?: ReadonlySet<string> | null;
  // A doer's delivered documents, whose `paths` a bare test name is searched under.
  profile?: { entries: readonly (DocumentScope & { id: string })[] } | null;
  // The same, by document id, for a reviewer (`attestationContextFor`), which holds no profile.
  documentScopes?: ReadonlyMap<string, DocumentScope>;
  // The claims a `claim:` locator may name, by citation key (verified-review-cycle 1.4): for a
  // doer, its own (`k3`) and its upstream deliveries' (`detailed_design/k3`); for a reviewer, each
  // producer's (`<producer>/k3`). Put on by the submit gate (`withEvidenceContents`,
  // `withUpstreamClaims`). Absent: not known — a claim locator is not checked.
  claims?: ClaimCatalogue;
}

export type EvidenceFailure =
  | { kind: 'line_out_of_range'; line: number; lineCount: number }
  | { kind: 'quote_malformed' }
  | { kind: 'quote_mismatch'; line: number; actual: string }
  | ({ kind: 'test_missing' } & MissingTest);

// A named test that is not there (1.5): where it was looked for, and what tests are there.
export interface MissingTest {
  // The test name, as compared: wrapping quotes taken off.
  name: string;
  // The file the locator names; null for a bare name.
  path: string | null;
  // The named file is not in the work at all.
  fileAbsent: boolean;
  // The test files searched, at most SEARCHED_FILES_SHOWN; `searchedCount` counts them all.
  searched: string[];
  searchedCount: number;
  // The titles those files declare, at most TEST_TITLES_SHOWN, each cut at TEST_TITLE_MAX_CHARS;
  // `titleCount` counts them all.
  titles: string[];
  titleCount: number;
}

export type EvidenceNotChecked =
  // The locator names no line (`path`, `path#section`).
  | 'no_line'
  // The gate holds no bytes for the file.
  | 'not_read'
  // The read failed or hit a cap.
  | 'read_failed'
  // An evidence kind code does not check (`none`), or a locator with nothing in it to look for.
  | 'kind_unchecked'
  // A named test the code cannot tell is there: the name is parameterised, or a searched file
  // declares a title the code cannot read (`.each`, a template substitution, an expression).
  | 'title_generated'
  // A named test in a test file whose language has no title reader (Python, Go, Ruby — the
  // reader reads JS/TS only; one-citation-reader-and-shared-helpers 7.1): cited by path, or a bare
  // name found in no file that has one.
  | 'no_title_reader'
  // A named test that is not there, before the work's code exists — not written yet (Q3).
  | 'test_not_written'
  // A bare test name with nowhere to search: the document names no `paths`, or no test file is
  // under them.
  | 'no_test_files'
  // A bare test name, or a named file that is not read, without the work's listing.
  | 'not_listed';

export type EvidenceCheck =
  | { outcome: 'passed' }
  | { outcome: 'failed'; failure: EvidenceFailure }
  | { outcome: 'not_checked'; reason: EvidenceNotChecked };

const PASSED: EvidenceCheck = { outcome: 'passed' };

/**
 * What the citation reader looks a locator up in at the gate (`lookupAtGate`): the files the
 * submission writes, the reads at submit, the work's files, and the worktree's listing — the
 * typed one taken at submit; without it, the snapshot predicate (`pathExists`) answers for the one
 * path `locator` names, as a listing of that path alone (a null predicate: no listing, not
 * checked).
 */
function citationSourcesOf(
  ctx: EvidenceContents,
  locator?: Locator,
  options?: Pick<LookupOptions, 'evidenceKind'>,
): CitationSources {
  return {
    ...(ctx.written !== undefined && { written: ctx.written }),
    ...(ctx.contents !== undefined && { contents: ctx.contents }),
    ...(ctx.workFiles !== undefined && { workFiles: ctx.workFiles }),
    ...(ctx.claims !== undefined && { claims: ctx.claims }),
    listing: listingAtGate(ctx, locator, options),
  };
}

/**
 * Whether what `locator` names is there, as the gate holds it (`citationSourcesOf`) — the reader's
 * own `lookup`, so the gate's answer is the judge's.
 */
export function lookupAtGate(
  locator: Locator,
  ctx: EvidenceContents,
  options: LookupOptions,
): LookupResult {
  return lookup(locator, citationSourcesOf(ctx, locator, options), options);
}

// The listing a lookup at the gate reads: the typed one; else the snapshot predicate's answer for
// the path asked, as a listing of that path alone (its kind unknown, read as a file); else none.
// A bare `name_test` locator names a test, not a path: the predicate has nothing to say of it.
function listingAtGate(
  ctx: EvidenceContents,
  locator: Locator | undefined,
  options: Pick<LookupOptions, 'evidenceKind'> | undefined,
): Listing | null {
  if (ctx.listing != null) return ctx.listing;
  const exists = ctx.pathExists;
  if (exists == null || locator?.path == null) return null;
  if (options?.evidenceKind === 'name_test' && locator.bare === true) return null;
  const path = locator.path;
  return {
    entries: new Map(path !== '' && exists(path) ? [[path, 'file' as const]] : []),
    unwalked: new Set(),
  };
}

/**
 * The check one evidence kind gets, for one `holds` locator. `documentId`: the document the
 * answer is to — whose `paths` a bare test name is searched under; absent, a bare name is not
 * checked.
 */
export function checkEvidence(
  evidence: DocumentEvidence,
  locator: string,
  ctx: EvidenceContents,
  documentId?: string,
): EvidenceCheck {
  switch (evidence) {
    case 'cite_file': {
      return checkCitedLine(locator, ctx);
    }
    case 'quote_line': {
      return checkQuotedLine(locator, ctx);
    }
    case 'name_test': {
      return checkNamedTest(locator, ctx, documentId);
    }
    case 'none': {
      return { outcome: 'not_checked', reason: 'kind_unchecked' };
    }
  }
}

/** A `path:line` citation (`:L12`, `#L12`): the line is one the file has. */
export function checkCitedLine(locator: string, ctx: EvidenceContents): EvidenceCheck {
  const cited = parseLocator(locator);
  if (cited.path === null || cited.line === undefined) {
    return { outcome: 'not_checked', reason: 'no_line' };
  }
  const found = lookupAtGate(cited, ctx, { need: 'place', evidenceKind: 'cite_file' });
  return found.found === true ? PASSED : notFound(found, 'cite_file');
}

/**
 * The locator a `quote_line` answer cites, when it is one: a repo path, a line, and the text quoted
 * after a dash separator (`path:line — quoted text`). Null: not of that form.
 */
export function quotedLocatorOf(locator: string): Locator | null {
  const cited = parseLocator(locator);
  return cited.path === null || cited.line === undefined || cited.quote === undefined
    ? null
    : cited;
}

/** A `path:line — quoted text` locator: the text is at, or within the window of, the line. */
export function checkQuotedLine(locator: string, ctx: EvidenceContents): EvidenceCheck {
  const cited = quotedLocatorOf(locator);
  if (cited?.line === undefined || cited.quote === undefined) {
    return { outcome: 'failed', failure: { kind: 'quote_malformed' } };
  }
  const found = lookupAtGate(cited, ctx, { need: 'place', evidenceKind: 'quote_line' });
  if (found.found !== true || found.content === undefined) return notFound(found, 'quote_line');
  const lines = splitLines(found.content);
  const from = Math.max(1, cited.line - QUOTE_LINE_WINDOW);
  const to = Math.min(lines.length, cited.line + QUOTE_LINE_WINDOW);
  const window = collapseWhitespace(lines.slice(from - 1, to).join('\n'));
  if (window.includes(cited.quote)) return PASSED;
  return {
    outcome: 'failed',
    failure: { kind: 'quote_mismatch', line: cited.line, actual: actualLine(lines, cited.line) },
  };
}

// ── name_test (in-session-doer-validation 1.5) ──────────────────────────────

// What a missing test's finding re-emits, at most: the titles the searched files declare, each
// cut, and the files searched.
export const TEST_TITLES_SHOWN = 20;
export const TEST_TITLE_MAX_CHARS = 120;
export const SEARCHED_FILES_SHOWN = 10;

/**
 * A `name_test` locator (`path — test name`, or a bare test name): a test of exactly that title is
 * declared in the file it names, or — for a bare name — in one of the test files under the
 * document's `paths` in the work's listing (`lookup`, which reads a bare path such as `works` as
 * the test name it is). A name found passes wherever it is asked. One not found fails only where
 * the work's code exists (`codeExists`), and only when every file it could be in was read and
 * declares no title the code cannot read; otherwise it is not checked.
 */
export function checkNamedTest(
  locator: string,
  ctx: EvidenceContents,
  documentId?: string,
): EvidenceCheck {
  const cited = parseLocator(locator);
  // A claim locator is searched for as the test name its text spells (`lookup`), never skipped.
  const empty = cited.path === null && cited.name === undefined && cited.outside === undefined;
  if (empty && !isClaimLocator(cited)) {
    return { outcome: 'not_checked', reason: 'kind_unchecked' };
  }
  const scope = documentScopeOf(documentId, ctx);
  const found = lookupAtGate(cited, ctx, {
    need: 'place',
    evidenceKind: 'name_test',
    ...(scope !== undefined && { scope }),
    ...(ctx.codeExists === true && { codeExists: true }),
  });
  if (found.found === true) return PASSED;
  if (found.found === null) return notChecked(found.why, 'name_test');
  const missing = missingTestIn(found, cited);
  return missing === null ? notFound(found, 'name_test') : { outcome: 'failed', failure: missing };
}

// The missing test a lookup's miss says: a test file that is not in the work, or a name no file
// searched declares. Null for any other miss.
function missingTestIn(
  missing: Missing,
  cited: Locator,
): ({ kind: 'test_missing' } & MissingTest) | null {
  // A locator naming a file and no test: the name it gives is its text.
  const name = cited.name ?? collapseWhitespace(cited.raw);
  if (missing.why === 'no_file' && missing.path !== null) {
    return {
      kind: 'test_missing',
      name,
      path: missing.path,
      fileAbsent: true,
      searched: [],
      searchedCount: 0,
      titles: [],
      titleCount: 0,
    };
  }
  if (missing.why !== 'name_not_found') return null;
  const searched = missing.searched ?? [];
  const titles = missing.titles ?? [];
  return {
    kind: 'test_missing',
    name: missing.name ?? name,
    path: missing.path,
    fileAbsent: false,
    searched: searched.slice(0, SEARCHED_FILES_SHOWN),
    searchedCount: searched.length,
    titles: titles
      .slice(0, TEST_TITLES_SHOWN)
      .map((title) => truncate(title, TEST_TITLE_MAX_CHARS)),
    titleCount: titles.length,
  };
}

// What a lookup that did not find the place says to an evidence check: a line past the end
// fails; anything else is not checked here — a path that is not there is the conformance rule's
// citation finding, not this check's.
function notFound(found: LookupResult, kind: DocumentEvidence): EvidenceCheck {
  if (found.found === null) return notChecked(found.why, kind);
  if (found.found) return { outcome: 'not_checked', reason: 'not_read' };
  if (found.why === 'line_past_end') {
    return {
      outcome: 'failed',
      failure: { kind: 'line_out_of_range', line: found.line, lineCount: found.lineCount },
    };
  }
  // The file is not there: nothing could be read of it.
  return { outcome: 'not_checked', reason: 'read_failed' };
}

// Why the reader could not tell, as an evidence check says it.
function notChecked(why: UncheckedWhy, kind: DocumentEvidence): EvidenceCheck {
  switch (why) {
    case 'not_read': {
      return { outcome: 'not_checked', reason: 'not_read' };
    }
    case 'no_snapshot': {
      return { outcome: 'not_checked', reason: kind === 'name_test' ? 'not_listed' : 'not_read' };
    }
    case 'title_generated':
    case 'no_title_reader':
    case 'test_not_written':
    case 'no_test_files': {
      return { outcome: 'not_checked', reason: why };
    }
    case 'oversized':
    case 'outside_worktree':
    case 'unreadable':
    case 'cap': {
      return { outcome: 'not_checked', reason: 'read_failed' };
    }
    // A claim locator with no catalogue handed in: nothing to look in.
    case 'no_claims': {
      return { outcome: 'not_checked', reason: 'not_read' };
    }
  }
}

/** The scope a document's bare test names are searched under; undefined when not known. */
export function documentScopeOf(
  documentId: string | undefined,
  ctx: Pick<EvidenceContents, 'profile' | 'documentScopes'>,
): DocumentScope | undefined {
  if (documentId === undefined) return undefined;
  const scoped = ctx.documentScopes?.get(documentId);
  if (scoped !== undefined) return scoped;
  const entry = ctx.profile?.entries.find((candidate) => candidate.id === documentId);
  return entry === undefined
    ? undefined
    : {
        paths: entry.paths,
        ...(entry.excludePaths !== undefined && { excludePaths: entry.excludePaths }),
      };
}

// A `holds` answer whose named test is not there, as a finding names it.
export type MissingTestItem = { id: string; locator: string } & MissingTest;

export interface NameTestMissingFinding {
  rule: 'name_test_missing';
  items: MissingTestItem[];
}

/** The doer's answers whose named test is not there; null when there is none. */
export function nameTestMissingFinding(
  checks: readonly { id: string; locator: string; check: EvidenceCheck }[],
): NameTestMissingFinding | null {
  const items = checks.flatMap(({ id, locator, check }) =>
    check.outcome === 'failed' && check.failure.kind === 'test_missing'
      ? [{ id, locator, ...missingTestOf(check.failure) }]
      : [],
  );
  return items.length > 0 ? { rule: 'name_test_missing', items } : null;
}

/** The missing test of a failed check, without its kind. */
export function missingTestOf(failure: { kind: 'test_missing' } & MissingTest): MissingTest {
  return {
    name: failure.name,
    path: failure.path,
    fileAbsent: failure.fileAbsent,
    searched: failure.searched,
    searchedCount: failure.searchedCount,
    titles: failure.titles,
    titleCount: failure.titleCount,
  };
}

/** The corrective deny voice for the doer's missing tests. */
export function renderNameTestMissing(finding: NameTestMissingFinding): string {
  const cited = finding.items.map((item) => `${item.id} names ${missingTestLine(item)}`);
  return `${cited.join('; ')}. ${NAME_A_REAL_TEST}`;
}

// What to do about a missing test — the doer's and the reviewer's denials alike.
export const NAME_A_REAL_TEST =
  'Name a test that is there — `path — title`, the title exactly as its `it(` or `test(` call spells it — or write that test, then re-submit.';

/** One missing test as a denial names it: where it was looked for, and what is there instead. */
export function missingTestLine(missing: MissingTest): string {
  const name = JSON.stringify(missing.name);
  if (missing.path !== null && missing.fileAbsent) {
    return `the test ${name} in ${missing.path}, a file that is not in the work`;
  }
  const where = missing.path === null ? searchedLine(missing) : `in ${missing.path}`;
  return `the test ${name}, but no test of that title is declared ${where} — ${titlesLine(missing)}`;
}

function searchedLine(missing: MissingTest): string {
  const files = countOf(missing.searchedCount, 'test file');
  const listed = [
    ...missing.searched,
    ...unlisted(missing.searchedCount, missing.searched.length),
  ].join(', ');
  return `in the ${files} under the document's paths (${listed})`;
}

function titlesLine(missing: MissingTest): string {
  if (missing.titleCount === 0) return 'no test is declared there';
  const titles = [
    ...missing.titles.map((title) => JSON.stringify(title)),
    ...unlisted(missing.titleCount, missing.titles.length),
  ].join(', ');
  return `the tests there: ${titles}`;
}

// `andMore`'s `… and N more` for what a list already cut to `shown` of `count` left out (the finding
// keeps the shown ones and the count); nothing when it left none out.
function unlisted(count: number, shown: number): string[] {
  return andMore(
    Array.from({ length: Math.max(0, count - shown) }, () => ''),
    0,
  );
}

function actualLine(lines: readonly string[], line: number): string {
  return oneLine(lines[line - 1] ?? '', ACTUAL_LINE_MAX_CHARS);
}
