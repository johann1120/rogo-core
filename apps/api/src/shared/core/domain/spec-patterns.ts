// A repository's spec patterns (developer-loop-speed-and-judge-convergence 5.4): the globs that
// say which of its files are specs. The developer's `deferredSpecs` — specs its sandbox cannot run,
// left to the required verification script — are held to them: an entry that matches none is not
// a spec, and is refused.
//
// Read from `settings.verification.specPatterns` (repo-root-relative globs, `**` and `{a,b}` as
// `path.matchesGlob` reads them). Absent, empty or malformed, the defaults below stand: the JS/TS
// `*.spec.*` / `*.test.*` conventions (which cover every spec rogo-mvp's manifest may name: its
// `*.e2e.spec.ts`, `test/integration/**/*.spec.ts`, `test/sim/**/*.sim.spec.ts`, its web suite's
// `test/e2e/**/*.spec.ts` and the web unit specs `{src,app,test}/**/*.spec.{ts,tsx}`) and a bare
// `*.e2e.*`. PURE.

import path from 'node:path';

import { isRecord } from '@rogo/api-schemas/primitives';

const SCRIPT_EXTENSIONS = '{ts,tsx,mts,cts,js,jsx,mjs,cjs}';

export const DEFAULT_SPEC_PATTERNS: readonly string[] = [
  `**/*.spec.${SCRIPT_EXTENSIONS}`,
  `**/*.test.${SCRIPT_EXTENSIONS}`,
  `**/*.e2e.${SCRIPT_EXTENSIONS}`,
];

/** The repository's spec patterns: its own when it declares a usable list, the defaults else. */
export function readSpecPatterns(settings: unknown): readonly string[] {
  const verification = recordOf(recordOf(settings)['verification']);
  const declared = verification['specPatterns'];
  if (!Array.isArray(declared)) return DEFAULT_SPEC_PATTERNS;
  const patterns = declared
    .filter((entry): entry is string => typeof entry === 'string')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
  return patterns.length === 0 || patterns.length !== declared.length
    ? DEFAULT_SPEC_PATTERNS
    : patterns;
}

/** Whether a repo-root-relative path is a spec by these patterns. */
export function isSpecPath(relPath: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => path.posix.matchesGlob(relPath, pattern));
}

// A spec's own suffixes, taken off its file name to the stem its source carries: `a.spec.ts`,
// `a.test.tsx`, `a.e2e.spec.ts`, `a.process.spec.ts`, `a.int.spec.ts`, `a.sim.spec.ts`.
const SPEC_SUFFIX =
  /(?:\.(?:e2e|int|sim|process|browser|fake|contract))*\.(?:spec|test|e2e)\.[cm]?[jt]sx?$/u;
const SOURCE_EXTENSION = /\.[cm]?[jt]sx?$/u;

/** A file name less its spec suffixes, or its extension for a source: what spec and source share. */
export function specStemOf(relPath: string): string {
  const name = relPath.split('/').at(-1) ?? relPath;
  return name.replace(SPEC_SUFFIX, '').replace(SOURCE_EXTENSION, '');
}

/**
 * The specs among `files` for one source path (model-step-tools 5.7): every file the patterns call
 * a spec whose stem is the source's — beside it first, then anywhere else in the tree. A spec path
 * itself is its own. PURE.
 */
export function specsForSource(
  source: string,
  files: Iterable<string>,
  patterns: readonly string[],
): string[] {
  if (isSpecPath(source, patterns)) return [source];
  const stem = specStemOf(source);
  const dir = source.includes('/') ? source.slice(0, source.lastIndexOf('/')) : '';
  const specs = [...files].filter(
    (file) => file !== source && isSpecPath(file, patterns) && specStemOf(file) === stem,
  );
  const beside = (file: string) =>
    file.slice(0, Math.max(0, file.lastIndexOf('/'))) === dir ? 0 : 1;
  return specs.toSorted((a, b) => beside(a) - beside(b) || a.localeCompare(b));
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
