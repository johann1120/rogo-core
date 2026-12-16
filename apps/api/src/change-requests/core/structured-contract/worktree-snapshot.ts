/* eslint-disable security/detect-non-literal-fs-filename -- paths derive from the worktree root */
// One worktree file-set snapshot, taken before a run, so a gate's
// path-existence rule can be a pure synchronous predicate.
//
// Extracted from solution-design's citation gate when release-plan became the
// second contract that must ask "does this path exist?". Both need the same
// three decisions and neither should re-make them: which directories to skip,
// what a runaway repo does, and — the important one — what an unreadable
// worktree means.
//
// A snapshot we could not take answers `true` for EVERYTHING. "We failed to
// look" is not evidence a path is invented; denying on it would turn an
// infrastructure hiccup into a model correction the model cannot satisfy.

import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import path from 'node:path';

import { normalizeRepoPath } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import type { Listing, ListingKind } from '../../../shared/core/domain/citation/types.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';

const SKIP_DIRS = new Set(['.git', 'node_modules', '.pnpm', 'dist', 'build', '.next']);

// Runaway-repo backstop. A snapshot that hit the cap is PARTIAL, and a
// partial snapshot would deny real paths — so it is discarded entirely
// (null) rather than half-trusted.
export const MAX_SNAPSHOT_ENTRIES = 50_000;

export interface SnapshotLimits {
  // The most entries a snapshot holds before it is discarded (`MAX_SNAPSHOT_ENTRIES`).
  maxEntries?: number;
}

/**
 * The worktree's typed listing (one-citation-reader-and-shared-helpers 3.7): every
 * repo-root-relative path walked, with what it is — a `file`, a `directory`, a `symlink` (never
 * followed, whatever it points at) or `other` (a socket, a FIFO, a device). A skipped directory
 * (`SKIP_DIRS`: `.git`, `node_modules`, `dist`, …) is listed as a directory and not walked, and so
 * is a directory whose read failed for a reason that is not absence: both are in `unwalked`, so a
 * path under one is not known either way, never "not there". Null means "we could not look" — an
 * unreadable or absent worktree, an empty one, or a repo bigger than the cap.
 */
export async function snapshotWorktree(
  worktreePath: string,
  limits: SnapshotLimits = {},
): Promise<Listing | null> {
  const maxEntries = limits.maxEntries ?? MAX_SNAPSHOT_ENTRIES;
  const walk: Walk = { entries: new Map(), unwalked: new Set(), queue: [''] };
  for (let rel = walk.queue.pop(); rel !== undefined; rel = walk.queue.pop()) {
    record(walk, rel, await direntsOf(worktreePath, rel));
    if (walk.entries.size > maxEntries) return null;
  }
  return walk.entries.size === 0 ? null : { entries: walk.entries, unwalked: walk.unwalked };
}

// A walk in progress: what it has listed, what it will not walk, and what it walks next.
interface Walk {
  readonly entries: Map<string, ListingKind>;
  readonly unwalked: Set<string>;
  readonly queue: string[];
}

// One directory's entries into the walk: each listed with its kind, a directory queued unless it
// is skipped. A directory that could not be read (null) is unwalked.
function record(walk: Walk, rel: string, dirents: readonly Dirent[] | null): void {
  if (dirents === null) {
    if (rel !== '') walk.unwalked.add(rel);
    return;
  }
  for (const dirent of dirents) {
    const child = rel === '' ? dirent.name : `${rel}/${dirent.name}`;
    const kind = kindOf(dirent);
    walk.entries.set(child, kind);
    if (kind !== 'directory') continue;
    if (SKIP_DIRS.has(dirent.name)) walk.unwalked.add(child);
    else walk.queue.push(child);
  }
}

// Every repo-root-relative file AND directory path — `snapshotWorktree`'s paths, without their
// kinds. Null means "we could not look" — an unreadable or absent worktree, or a repo bigger than
// the cap.
export async function snapshotWorktreeFiles(worktreePath: string): Promise<Set<string> | null> {
  const listing = await snapshotWorktree(worktreePath);
  return listing === null ? null : new Set(listing.entries.keys());
}

// One directory's entries. Its entries are missing from the snapshot when the read fails (an empty
// snapshot reads as "could not look"): a directory gone mid-walk is debug and reads as empty; any
// other error is a warning and null — the directory is unwalked, what is under it not looked at.
async function direntsOf(worktreePath: string, rel: string): Promise<Dirent[] | null> {
  return await readdir(path.join(worktreePath, rel), { withFileTypes: true }).catch(
    (error: unknown) => {
      if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) {
        getLogger().debug({ dir: rel, err: error }, 'worktree_snapshot.dir_absent');
        return [];
      }
      getLogger().warn({ dir: rel, err: error }, 'worktree_snapshot.dir_unread');
      return null;
    },
  );
}

// What a directory entry is, as the walk saw it — a symlink is not followed.
function kindOf(dirent: Dirent): ListingKind {
  if (dirent.isFile()) return 'file';
  if (dirent.isDirectory()) return 'directory';
  if (dirent.isSymbolicLink()) return 'symlink';
  return 'other';
}

// The CR docs dir as a repo-root-relative path (`_rogo/change-requests/CR-<n>-<slug>`), from the
// absolute pair a gate context is handed (`GateContextInput.worktreePath` / `crDocsDir`) — what a
// contract prefixes the files its submit renders with, to name them as a citation would. Null
// when the docs dir is not inside the worktree, or is the worktree itself.
export function docsDirRelative(worktreePath: string, crDocsDir: string): string | null {
  if (!isInsideRoot(worktreePath, crDocsDir, { rootCounts: false })) return null;
  return path.relative(worktreePath, crDocsDir).split(path.sep).join('/');
}

// The TRI-STATE variant (doc-catalog Phase 5): `null` when the snapshot
// could not be taken, so a consumer can say "not checked" out loud instead
// of silently answering true — the document-conformance rule accepts the
// row but logs, never claims the citation "passed".
export async function buildPathExistsOrNull(
  worktreePath: string,
): Promise<((relPath: string) => boolean) | null> {
  return pathExistsIn(await snapshotWorktree(worktreePath));
}

// The same TRI-STATE predicate over a listing already taken (`snapshotWorktree`), so a gate context
// that keeps the typed listing walks the worktree once: null when the listing could not be taken,
// else whether the path is listed — a file, a directory or a link.
const PATH_SNAPSHOTS = new WeakMap<object, Listing>();

/** The exact facts captured by a shared existence predicate, for submission binding. */
export function pathExistenceSnapshot(predicate: object): Listing | undefined {
  return PATH_SNAPSHOTS.get(predicate);
}

export function pathExistsIn(listing: Listing | null): ((relPath: string) => boolean) | null {
  if (listing === null) return null;
  // './src/x.ts' and 'src/x.ts' name the same file; the listing holds the repo path.
  const exists = (relPath: string) => listing.entries.has(normalizeRepoPath(relPath) ?? relPath);
  PATH_SNAPSHOTS.set(exists, listing);
  return exists;
}
