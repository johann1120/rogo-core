// What a test file declares, and which test files a bare test name is searched in (_plans/one-
// citation-reader-and-shared-helpers.md, 3.2): the one reading of a test's title that the ledger's
// `name_test` check and the citation reader's `lookup` share. Moved from the obligation ledger's
// evidence checks (`governance/core/obligation-ledger/evidence-checks.ts`), which re-exports it,
// because the citation reader may not import governance. Which files are test files is the shared
// classifier's (`../test-files.ts`, 7.1). JS/TS only: a file `hasTitleReader` refuses is not read.
//
// A test is an `it(` / `test(` call, with any chain of members before its call (`it.only(`,
// `test.concurrent.skip(`); a suite is a `describe(` / `suite(` call. A title is read only when
// the first argument is a string literal, or a template literal with no substitution, standing
// alone. Anything else — a `.each` / `.for` table, a template substitution, a concatenation, a
// variable — is a generated title the code cannot read, and is counted, not guessed. Plain text
// scanning, not a parser: a test runner reads the same source, and every JS/TS test file is read
// the same way whether it parses or not.

import { collapseWhitespace, isUnder } from '@rogo/api-schemas/primitives';

import { DEFAULT_SPEC_PATTERNS } from '../spec-patterns.js';
import { hasTitleReader, isTestFile } from '../test-files.js';
import type { DocumentScope } from './types.js';

export { isTestFile } from '../test-files.js';

/** What a file declares: its tests' and its suites' literal titles, in source order, and how many
 * test declarations have a title the code cannot read. */
export interface TestDeclarations {
  tests: string[];
  suites: string[];
  generated: number;
}

/** One declared title and the 1-based line its declaration's name (`it`, `describe`, …) is on. */
export interface TestTitle {
  title: string;
  line: number;
}

/** `TestDeclarations` with each title's line: where `lookup` places a test it found. */
export interface LocatedTestDeclarations {
  tests: TestTitle[];
  suites: TestTitle[];
  generated: number;
}

/**
 * A name a test table or a template fills in: printf-style (`%s`, `%#`) or `${…}` / `$name`. A
 * cited name of that shape is not looked for — no declared title can equal it.
 */
export const GENERATED_NAME_RE = /%[sdifjoO#]|\$\{|\$[A-Za-z_]/;

// A declaration's name, not part of a longer identifier or a member (`/x/.test(`).
const DECLARATION_RE = /(?<![\w$.])(it|test|describe|suite)(?![\w$])/g;
const MEMBER_RE = /^[A-Za-z]+/;
const MEMBER_MAX_CHARS = 32;
// Members that call the test once per row of a table: the title is generated.
const TABLE_MEMBERS: ReadonlySet<string> = new Set(['each', 'for']);
const WHITESPACE_RE = /\s/;
const ESCAPED: ReadonlyMap<string, string> = new Map([
  ['n', '\n'],
  ['t', '\t'],
  ['r', '\r'],
]);

/**
 * The test and suite declarations of a source file, each title with the line it is declared on
 * (the line of `it` / `describe`; `\n` and `\r\n` end a line, as `splitLines` reads them). A name
 * that is not called (`import { test }`) declares nothing.
 */
export function testTitlesOf(source: string): LocatedTestDeclarations {
  const declared: LocatedTestDeclarations = { tests: [], suites: [], generated: 0 };
  const lineOf = lineCounter(source);
  for (const match of source.matchAll(DECLARATION_RE)) {
    const call = declarationAt(source, match.index + match[0].length);
    if (call === null) continue;
    const test = match[1] === 'it' || match[1] === 'test';
    if (call.title === null) {
      if (test) declared.generated += 1;
    } else if (test) {
      declared.tests.push({ title: call.title, line: lineOf(match.index) });
    } else {
      declared.suites.push({ title: call.title, line: lineOf(match.index) });
    }
  }
  return declared;
}

/**
 * The test and suite declarations of a source file, titles only — `testTitlesOf` without the
 * lines. The shape the ledger's `name_test` check and its refusal text read.
 */
export function testDeclarationsOf(source: string): TestDeclarations {
  const located = testTitlesOf(source);
  return {
    tests: located.tests.map((test) => test.title),
    suites: located.suites.map((suite) => suite.title),
    generated: located.generated,
  };
}

/**
 * Whether `name` is a test's title — or `suite > … > title`, every suite one the file declares.
 * Titles are compared with their whitespace collapsed.
 */
export function declares(declared: TestDeclarations, name: string): boolean {
  return matchedTest(declared.tests, declared.suites, name) !== -1;
}

/**
 * The declared test `name` names, by `declares`' rule — the first test of that title, with its
 * line; null when the file declares none.
 */
export function declaredTest(declared: LocatedTestDeclarations, name: string): TestTitle | null {
  const index = matchedTest(
    declared.tests.map((test) => test.title),
    declared.suites.map((suite) => suite.title),
    name,
  );
  return index === -1 ? null : (declared.tests.at(index) ?? null);
}

/**
 * Whether `relPath` is a test file (`isTestFile`, by the default spec patterns) whose titles
 * `testTitlesOf` cannot read (`hasTitleReader`): a Python, Go or Ruby test. A named test in it is
 * not checked (`no_title_reader`). A file that is no test file reads as one declaring no test.
 */
export function noTitleReader(relPath: string): boolean {
  return !hasTitleReader(relPath) && isTestFile(relPath, DEFAULT_SPEC_PATTERNS);
}

/**
 * The test files of `files` (`isTestFile` by `specPatterns`, the defaults unless given) under a
 * document's `paths` and outside its `excludePaths`, in path order — where a bare test name is
 * searched. A file with no title reader (`hasTitleReader`) is among them: the search says it could
 * not read it. A prefix and a file are compared by `isUnder`, so `./src/`, `src` and `src\` are one
 * prefix and a prefix that is not a repo path holds nothing. A document with no `paths`
 * (repo-wide) has none.
 */
export function testFilesIn(
  scope: DocumentScope,
  files: Iterable<string>,
  specPatterns: readonly string[] = DEFAULT_SPEC_PATTERNS,
): string[] {
  if (scope.paths.length === 0) return [];
  const excluded = scope.excludePaths ?? [];
  return [...files]
    .filter(
      (file) =>
        isTestFile(file, specPatterns) &&
        underAnyOf(file, scope.paths) &&
        !underAnyOf(file, excluded),
    )
    .toSorted((a, b) => a.localeCompare(b));
}

function underAnyOf(file: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => isUnder(file, prefix));
}

// The index of the test `name` names, or -1: a title equal to it, or — for `suite > … > title` —
// a title equal to its last segment with every suite segment a declared suite.
function matchedTest(tests: readonly string[], suites: readonly string[], name: string): number {
  const wanted = collapseWhitespace(name);
  const titled = (titles: readonly string[], title: string): number =>
    titles.findIndex((candidate) => collapseWhitespace(candidate) === title);
  const exact = titled(tests, wanted);
  if (exact !== -1) return exact;
  const segments = wanted.split(' > ');
  const test = segments.pop();
  if (segments.length === 0 || test === undefined) return -1;
  return segments.every((suite) => titled(suites, suite) !== -1) ? titled(tests, test) : -1;
}

// The 1-based line of an offset into `source`, by the `\n`s before it; offsets are asked in
// increasing order, so each `\n` is counted once.
function lineCounter(source: string): (offset: number) => number {
  let line = 1;
  let scanned = 0;
  return (offset) => {
    for (let at = source.indexOf('\n', scanned); at !== -1 && at < offset; ) {
      line += 1;
      scanned = at + 1;
      at = source.indexOf('\n', scanned);
    }
    return line;
  };
}

// After a declaration's name: its members, its call, and its title — null for a generated one.
// Null as a whole when the name is not called (`import { test }`, `test.name`).
function declarationAt(source: string, from: number): { title: string | null } | null {
  let at = skipSpaces(source, from);
  let table = false;
  while (source.charAt(at) === '.') {
    const start = skipSpaces(source, at + 1);
    const member = MEMBER_RE.exec(source.slice(start, start + MEMBER_MAX_CHARS))?.[0];
    if (member === undefined) return null;
    table ||= TABLE_MEMBERS.has(member);
    at = skipSpaces(source, start + member.length);
  }
  if (source.charAt(at) !== '(') return null;
  if (table) return { title: null };
  const literal = literalAt(source, skipSpaces(source, at + 1));
  if (literal === null) return { title: null };
  // A literal that does not stand alone (`'a' + b`) is an expression.
  const next = source.charAt(skipSpaces(source, literal.end));
  return next === ',' || next === ')' ? { title: literal.text } : { title: null };
}

// A string literal, or a template literal with no substitution, at `at`: its text and the
// index after its closing quote; null for anything else.
function literalAt(source: string, at: number): { text: string; end: number } | null {
  const quote = source.charAt(at);
  if (quote !== "'" && quote !== '"' && quote !== '`') return null;
  let text = '';
  for (let index = at + 1; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (char === '\\') {
      const escaped = source.charAt(index + 1);
      text += ESCAPED.get(escaped) ?? escaped;
      index += 1;
      continue;
    }
    if (char === quote) return { text, end: index + 1 };
    if (quote === '`' && char === '$' && source.charAt(index + 1) === '{') return null;
    if (quote !== '`' && char === '\n') return null;
    text += char;
  }
  return null;
}

function skipSpaces(source: string, from: number): number {
  let at = from;
  while (at < source.length && WHITESPACE_RE.test(source.charAt(at))) at += 1;
  return at;
}
