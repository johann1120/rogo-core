// Is this a test file (_plans/one-citation-reader-and-shared-helpers.md, 7.1): one answer for the
// planner's phase rules (`phase_without_test`), the bare test-name search the obligation ledger and
// the judge share (`citation/test-titles.ts` `testFilesIn`), the code map's read sets and the
// intake's fact sheet. A path is a test file by any one of:
//   - the repository's spec patterns (`spec-patterns.ts`: its `settings.verification.specPatterns`,
//     else the JS/TS defaults `*.spec.*`, `*.test.*` and `*.e2e.*`) — what the developer's
//     `deferredSpecs` and the spec manifest are held to;
//   - a JS/TS script under a `test`, `tests` or `__tests__` folder (mocha's `test/*.js`, a helper
//     the suite loads);
//   - the Python, Go and Ruby conventions: `foo_test.py` / `.go` / `.rb`, `test_foo.py`,
//     `foo_spec.rb`.
// The path is read as a repo path (`normalizeRepoPath`), so `./src/a.spec.ts` and `src\a.spec.ts`
// are `src/a.spec.ts`.
//
// Whether a test's title can be read out of a file is a separate question (`hasTitleReader`): the
// reader of test declarations (`citation/test-titles.ts` `testTitlesOf`) reads JS/TS `it(` /
// `test(` calls only. A named test in a Python, Go or Ruby file is therefore not checked
// (`no_title_reader`), never refused for a title the code cannot read. PURE.

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { isSpecPath } from './spec-patterns.js';

// A JS/TS script: what the title reader reads, and what a test folder holds as tests.
const SCRIPT_FILE_RE = /\.[cm]?[jt]sx?$/;
const TEST_DIRS: ReadonlySet<string> = new Set(['test', 'tests', '__tests__']);
// `foo_test.py`, `foo_test.go`, `foo_test.rb`, `test_foo.py`, `foo_spec.rb`.
const OTHER_LANGUAGE_TEST_RES: readonly RegExp[] = [
  /_test\.(?:py|go|rb)$/,
  /(?:^|\/)test_[^/]+\.py$/,
  /_spec\.rb$/,
];

/**
 * Whether `relPath` is a test file: matched by `specPatterns` (the repository's, from
 * `readSpecPatterns`, or `DEFAULT_SPEC_PATTERNS`), a JS/TS script under a test folder, or a
 * Python, Go or Ruby test by its language's convention.
 */
export function isTestFile(relPath: string, specPatterns: readonly string[]): boolean {
  const path = normalizeRepoPath(relPath) ?? relPath;
  return (
    isSpecPath(path, specPatterns) ||
    scriptUnderTestDir(path) ||
    OTHER_LANGUAGE_TEST_RES.some((re) => re.test(path))
  );
}

/**
 * Whether Rogo can read a test's title out of `relPath`: a JS/TS script, the one language
 * `testTitlesOf` reads. A named test anywhere else is not checked.
 */
export function hasTitleReader(relPath: string): boolean {
  return SCRIPT_FILE_RE.test(relPath);
}

function scriptUnderTestDir(path: string): boolean {
  return SCRIPT_FILE_RE.test(path) && underTestDir(path);
}

/**
 * Whether `relPath` lies under a test folder — a `test`, `tests` or `__tests__` directory anywhere
 * on its path (`apps/api/test/unit/a.spec.ts`), not a spec beside its source (`src/a.spec.ts`).
 * What a table answer's test column is held to at detailed design (verified-review-cycle 4.2).
 */
export function underTestDir(relPath: string): boolean {
  const path = normalizeRepoPath(relPath) ?? relPath;
  return path
    .split('/')
    .slice(0, -1)
    .some((segment) => TEST_DIRS.has(segment));
}
