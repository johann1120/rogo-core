// `.gitignore` for the code-map walk.
//
// The walk has to agree with the repo about what "the repo's files" are.
// Before this, it did not: it listed every file on disk, so editor scratch,
// local caches and worktree copies arrived in the unclaimed report AND in the
// advisory read scope of every unscoped CR. None of that is code anybody
// authored, and no target repo is free of it.
//
// Why a parser and not a name list: `SKIP_DIRS` is a set of directory NAMES,
// shared with the solution-design containment gate, and it cannot express a
// path (`harness-runtimes/dsh/sessions-rogo`), a suffix (`*.tsbuildinfo`) or an
// exception (`!sessions-rogo/.gitkeep`). `.gitignore` is the statement the
// repo already makes about all three, in the file the repo already keeps up
// to date.
//
// Why not shell out to `git check-ignore`: this is `core`. It runs inside a
// Temporal activity against a worktree path and may not assume a git binary,
// a `.git` dir, or the ability to spawn anything.
//
// Faithful to git on the parts that decide a walk, deliberately not a full
// reimplementation:
//
//   · a pattern with a slash anywhere but the end is anchored to the folder
//     holding the `.gitignore`; any other pattern matches at any depth below it
//   · a trailing `/` matches directories only
//   · `!` re-includes, and the LAST matching line wins
//   · an ignored DIRECTORY is not descended into, so a negation cannot
//     re-include a file whose parent directory is excluded (git's own rule)
//   · `*` and `?` stop at `/`; `**` spans segments
//
// Not implemented, because nothing in the walk can observe the difference:
// `.git/info/exclude`, the global excludesfile, and `core.excludesFile`.

/* eslint-disable security/detect-non-literal-regexp -- the patterns come from the linted repo's own .gitignore, and the translation below emits only bounded, non-backtracking fragments */

import { escapeRegex } from '@rogo/api-schemas/primitives';

/** One `.gitignore` line, compiled. */
interface IgnoreRule {
  /** Matched against the path RELATIVE to the file's own directory. */
  test: RegExp;
  negate: boolean;
  dirOnly: boolean;
}

/** One `.gitignore` file and the directory it governs. */
export interface IgnoreScope {
  /** Repo-root-relative directory holding the file ('' = repo root). */
  base: string;
  rules: IgnoreRule[];
}

/**
 * Compile one `.gitignore`'s contents into the rules it states, in file order.
 *
 * A file that states nothing compiles to no rules, which is the same as not
 * being there — so a repo with no `.gitignore` anywhere walks exactly as it
 * did before this existed.
 */
export function compileGitignore(base: string, contents: string): IgnoreScope {
  const rules: IgnoreRule[] = [];
  for (const line of contents.split('\n')) {
    const rule = compileLine(line);
    if (rule !== null) rules.push(rule);
  }
  return { base, rules };
}

/**
 * Is this path ignored by the `.gitignore` files above it?
 *
 * `scopes` is shallowest-first — the order the walk found them in — and the
 * last matching rule across all of them decides, which is what makes a nested
 * `.gitignore` able to re-include what the root one excluded.
 */
export function isIgnored(
  scopes: readonly IgnoreScope[],
  relPath: string,
  isDirectory: boolean,
): boolean {
  let ignored = false;
  for (const scope of scopes) {
    const within = pathWithin(scope.base, relPath);
    if (within === null) continue;
    for (const rule of scope.rules) {
      if (rule.dirOnly && !isDirectory) continue;
      if (rule.test.test(within)) ignored = !rule.negate;
    }
  }
  return ignored;
}

// `relPath` expressed relative to `base`, or null when it is not under it.
function pathWithin(base: string, relPath: string): string | null {
  if (base === '') return relPath;
  return relPath.startsWith(`${base}/`) ? relPath.slice(base.length + 1) : null;
}

function compileLine(rawLine: string): IgnoreRule | null {
  let pattern = stripTrailingSpaces(rawLine);
  if (pattern === '' || pattern.startsWith('#')) return null;

  const negate = pattern.startsWith('!');
  if (negate) pattern = pattern.slice(1);
  // An escaped leading '#' or '!' is a literal one.
  if (pattern.startsWith(String.raw`\#`) || pattern.startsWith(String.raw`\!`)) {
    pattern = pattern.slice(1);
  }

  const dirOnly = pattern.endsWith('/');
  if (dirOnly) pattern = pattern.slice(0, -1);
  if (pattern === '') return null;

  // A leading slash anchors and is not part of the match; a slash anywhere
  // else anchors too, but IS part of it.
  const leadingSlash = pattern.startsWith('/');
  if (leadingSlash) pattern = pattern.slice(1);
  const anchored = leadingSlash || pattern.includes('/');

  return { test: patternToRegex(pattern, anchored), negate, dirOnly };
}

// Shell glob → anchored regex. `*`/`?` stop at a separator; `**` spans them.
function patternToRegex(pattern: string, anchored: boolean): RegExp {
  let source = '';
  let cursor = 0;
  while (cursor < pattern.length) {
    const consumed = translateAt(pattern, cursor);
    source += consumed.source;
    cursor += consumed.length;
  }
  // An unanchored pattern may match at any depth below the `.gitignore`.
  return new RegExp(`^${anchored ? '' : '(?:[^/]+/)*'}${source}$`);
}

function translateAt(pattern: string, cursor: number): { source: string; length: number } {
  const char = pattern.charAt(cursor);
  if (char === '*') return translateStar(pattern, cursor);
  if (char === '?') return { source: '[^/]', length: 1 };
  if (char === '[') return translateClass(pattern, cursor);
  if (char === '\\') {
    const next = pattern.charAt(cursor + 1);
    return next === '' ? { source: '\\\\', length: 1 } : { source: escapeRegex(next), length: 2 };
  }
  return { source: escapeRegex(char), length: 1 };
}

function translateStar(pattern: string, cursor: number): { source: string; length: number } {
  if (pattern.charAt(cursor + 1) !== '*') return { source: '[^/]*', length: 1 };
  const atSegmentStart = cursor === 0 || pattern.charAt(cursor - 1) === '/';
  // `a/**/b` — zero or more whole segments between the two.
  if (atSegmentStart && pattern.charAt(cursor + 2) === '/') {
    return { source: '(?:[^/]+/)*', length: 3 };
  }
  // `a/**` — everything below.
  if (atSegmentStart && cursor + 2 === pattern.length) return { source: '.*', length: 2 };
  // `a**b` is not a git wildcard; git reads it as a plain `*`.
  return { source: '[^/]*', length: 2 };
}

function translateClass(pattern: string, cursor: number): { source: string; length: number } {
  // A class runs to the first unescaped ']' that is not the first character.
  let end = cursor + 1;
  if (pattern.charAt(end) === '!' || pattern.charAt(end) === '^') end += 1;
  if (pattern.charAt(end) === ']') end += 1;
  while (end < pattern.length && pattern.charAt(end) !== ']') {
    end += pattern.charAt(end) === '\\' ? 2 : 1;
  }
  // Unterminated → a literal '['.
  if (end >= pattern.length) return { source: String.raw`\[`, length: 1 };
  const body = pattern.slice(cursor + 1, end);
  const negated = body.startsWith('!') || body.startsWith('^');
  return {
    source: `[${negated ? '^' : ''}${negated ? body.slice(1) : body}]`,
    length: end - cursor + 1,
  };
}

// Git strips trailing whitespace unless it is backslash-escaped, and a \r
// survives a CRLF file otherwise. Done by hand: the `\s+$` that says this in
// one line is the shape the ReDoS linter refuses, and it is right to.
function stripTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0) {
    const char = line.charAt(end - 1);
    if (char !== ' ' && char !== '\t' && char !== '\r') break;
    if (char !== '\r' && end >= 2 && line.charAt(end - 2) === '\\') break;
    end -= 1;
  }
  return line.slice(0, end);
}
