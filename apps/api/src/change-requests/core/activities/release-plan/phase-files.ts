// What a planned phase's files are, for the phase rules (_plans/mvp-rework/06-phase-rules.md, D3):
// a phase that names code names the tests for it (`phase_without_test`).
//
// A test is the shared classifier's (`shared/core/domain/test-files.ts` `isTestFile`,
// one-citation-reader-and-shared-helpers 7.1): the repository's spec patterns — so `*.e2e.*` is a
// test here as it is to the developer's `deferredSpecs` — a script under a test dir, and the
// Python, Go and Ruby conventions. Which of those files a test's title can be read out of is a
// separate question (`hasTitleReader`: JS/TS only), so a named test in a Python, Go or Ruby file is
// not checked by the obligation ledger rather than refused. PURE.

import { isTestFile } from '../../../../shared/core/domain/test-files.js';

// Source a test is written for: JS/TS, Python, Go, Ruby. No test convention is recognised for
// other languages, and no target repo uses them.
const CODE_FILE_RE = /\.(?:[cm]?[jt]sx?|py|go|rb)$/;
const CONFIG_FILE_RE = /(?:^|\/)[^/]*\.config\.[^/]+$/;
const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/;

/**
 * Code a test is written for: a JS/TS, Python, Go or Ruby source that is not itself a test (by
 * `specPatterns`, the repository's), not a tool's `*.config.*` and not a `*.d.ts` declaration.
 * Docs, config, SQL and Prisma are not code.
 */
export function isPhaseCodeFile(relPath: string, specPatterns: readonly string[]): boolean {
  return (
    CODE_FILE_RE.test(relPath) &&
    !isTestFile(relPath, specPatterns) &&
    !CONFIG_FILE_RE.test(relPath) &&
    !DECLARATION_FILE_RE.test(relPath)
  );
}
