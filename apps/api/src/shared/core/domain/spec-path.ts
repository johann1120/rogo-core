// Is this an acceptable spec path (_plans/one-citation-reader-and-shared-helpers.md, 7.2): one
// answer for every place a spec file is held to the required verification script's spec manifest
// (`spec-manifest.ts`) — the developer gate's `deferredSpecs` (D8/D9), the release-plan gate's
// `verifiedBy.specs` and the runner, which marks a manifest file `invalid`
// (`spec-manifest-report.ts`). Judged at submit with the same rule the runner applies, a path the
// runner would mark `invalid` is refused while the doer can still fix it.
//
// The rule, in order:
//   not_repo_relative  absolute, a drive, a `..` segment, or nothing at all (`normalizeRepoPath`)
//   unsafe_path        as the manifest writes it, a path a script may hand to a test runner:
//                      `/`-separated segments of letters, digits and `. _ @ + -` only, no `.` or
//                      `..` segment, at most 300 characters — anything else (a bracket, a
//                      parenthesis, a space, `$`, `*`, `\`, `//`) a shell or a test runner's
//                      filter reads as syntax
//   not_a_spec         no glob of the repository's spec patterns matches it (`spec-patterns.ts`)
//
// The path is judged as written, after only what the manifest itself does to an entry
// (`specManifestPath`: trimmed, every leading `./` dropped), so one string gets one answer
// wherever it is submitted. PURE.

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { isSpecPath } from './spec-patterns.js';

export type SpecPathProblem = 'not_repo_relative' | 'unsafe_path' | 'not_a_spec';

const SPEC_PATH_MAX = 300;
const SAFE_SEGMENT = /^[A-Za-z0-9._@+-]+$/;

/** The characters a spec path may hold, as a refusal names them. */
export const SPEC_PATH_CHARACTERS = "letters, digits and . _ @ + - between single '/'";

/** An entry as the spec manifest keeps it: trimmed, every leading `./` dropped. */
export function specManifestPath(entry: string): string {
  return entry.trim().replace(/^(?:\.\/)+/, '');
}

/**
 * What makes `path` unacceptable as a spec file of the manifest, or null when nothing does.
 * `patterns` are the repository's spec patterns (`readSpecPatterns`); null where they are not
 * known — the runner, handed the manifest and not the repository's settings — judges the path
 * alone, which is exactly what it marks `invalid`.
 */
export function specPathProblem(
  path: string,
  patterns: readonly string[] | null,
): SpecPathProblem | null {
  const written = specManifestPath(path);
  const repoPath = normalizeRepoPath(written);
  if (repoPath === null || repoPath === '') return 'not_repo_relative';
  if (!isSafePath(written)) return 'unsafe_path';
  if (patterns !== null && !isSpecPath(repoPath, patterns)) return 'not_a_spec';
  return null;
}

function isSafePath(path: string): boolean {
  return (
    path.length <= SPEC_PATH_MAX &&
    path
      .split('/')
      .every((segment) => SAFE_SEGMENT.test(segment) && segment !== '.' && segment !== '..')
  );
}
