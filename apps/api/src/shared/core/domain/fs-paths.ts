// Whether a filesystem path lies inside a root (_plans/one-citation-reader-and-shared-helpers.md,
// 2.3). The one precise test: the path relative to the root climbs out only when it IS `..`, or
// starts with `..` and a separator, or comes back absolute. A test that asks
// `rel.startsWith('..')` alone reads a child named `..x` (or `..hidden/a`) as outside; four copies
// did (tool-guard, auditTurns, docsDirRelative, deliveryArtifactPaths) until they moved here with
// the other inside-root checks (5.3). Every caller states whether the root itself counts.
//
// Lexical only: `.` and `..` segments are resolved, symlinks are not — a caller guarding against
// a link out of the root resolves both sides (`realpath`) first. A relative argument is resolved
// against the process's working directory, as `path.relative` does, so pass absolute paths. A
// path on another drive (Windows) comes back absolute from `relative` and is outside.

import path from 'node:path';

export interface InsideRootOptions {
  // Whether the root itself counts as inside. The callers differ on purpose — a guard over a
  // worktree admits the worktree itself (`tool-guard.ts`), while a docs folder that must sit
  // BELOW the worktree (`docsDirRelative`) and a file read (`worktree-read.ts`) reject it — so
  // every caller says which it wants.
  readonly rootCounts: boolean;
}

export function isInsideRoot(root: string, target: string, options: InsideRootOptions): boolean {
  const rel = path.relative(root, target);
  if (rel === '') return options.rootCounts;
  return !(rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel));
}
