/* eslint-disable security/detect-non-literal-fs-filename -- every path is contained in the worktree root before it is opened */
// Reading the files a submission names, just before its gate runs
// (design-review-convergence 5.3). The worktree snapshot (`worktree-snapshot.ts`)
// answers "is this path there?" from a listing taken before the run; a rule
// that asks "does this file say what the payload claims?" needs the bytes,
// and which bytes depends on the payload — so they are read at submit time,
// by a contract's `prepareGate` and by the capability-level evidence step
// (`judgedGateContext`, in-session-doer-validation 1.1), and handed to the pure
// gate as data.
//
// Bounded on purpose: a path the model wrote is untrusted input. It must be
// relative, free of `..`, and still inside the worktree once symlinks are
// resolved; the file must be a regular file under the size cap; and only so
// many are read per submit. Whatever fails any of that is NOT CHECKED —
// `content: null` with the reason — never "passed" and never a denial: "we
// did not look" is not evidence either way (the snapshot's tri-state rule).

import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import {
  listRepoFiles,
  MAX_LISTED_FILES,
} from '../../../governance/core/code-map-driven-governance/area-map.js';
import { getLogger } from '../../../logger.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import { isPinnedPath, pinnedReadFor } from '../scope/review-repositories.js';

// Big enough for any hand-written source file; a file past it is generated or
// vendored, and a claim about one is the reviewer's to check.
export const MAX_CITED_FILE_BYTES = 512 * 1024;
// Per submit, shared by every reader of it (`SubmitReader`). A submission
// citing more distinct files than this is checked on the first ones — the
// `must` answers' evidence first — and says so for the rest.
export const MAX_CITED_FILES = 50;
// Per submit, for the files a submission's claims are checked on (verified-review-cycle 2.2): their
// subjects and what a kind needs beside them (a script's package.json chain and entry). A budget of
// its own (`SubmitReader.budget`), so claims never crowd out the evidence reads, and evidence reads
// never starve the claims. Never read past: a claim whose file is past it is `over_file_cap`.
export const MAX_CLAIM_FILES = 60;
// What a directory's read lists of its entries, at most (one-citation-reader-and-shared-helpers
// 3.7) — enough to show what is there; `total` counts them all.
export const MAX_DIRECTORY_ENTRIES = 200;

// Why a file was not read. `absent` is the one a citation's author answers for: nothing is at the
// path (ENOENT, or a segment of it is a file — ENOTDIR). Every other reason is the reader's —
// a directory, a link out of the tree, a file past a cap, an error that is not absence — and says
// nothing of whether the citation is right (one-citation-reader-and-shared-helpers 1.1).
export type NotCheckedReason =
  | 'absent'
  | 'outside_worktree'
  | 'unreadable'
  | 'not_a_file'
  | 'oversized'
  | 'over_file_cap';

export interface WorktreeFileRead {
  // Repo-root-relative, normalised (`normalizeRepoPath`; one that is not a repo
  // path as written) — the key a gate looks the file up by.
  path: string;
  // The file's text, or null: not checked.
  content: string | null;
  // Why it was not checked; absent when `content` is set.
  notChecked?: NotCheckedReason;
  // A directory (`not_a_file`) whose entries could be listed: their names, sorted, a
  // subdirectory's ending in `/`, at most MAX_DIRECTORY_ENTRIES (3.7). Absent for anything else.
  entries?: string[];
  // How many entries the directory has in all — set only when `entries` is cut.
  total?: number;
}

export interface WorktreeReadLimits {
  maxBytes?: number;
  maxFiles?: number;
}

// Each distinct path once, in the order given. Never throws: every failure is
// a `notChecked` entry.
export async function readWorktreeFiles(
  worktreeRoot: string,
  relPaths: readonly string[],
  limits: WorktreeReadLimits = {},
): Promise<WorktreeFileRead[]> {
  return await createSubmitReader(worktreeRoot, limits).read(relPaths);
}

// The files a gate reads for one submission's citations — a design's cited lines and symbols, read
// by its contract's `prepareGate` (design-review-convergence 5.3): through the submit's reader when
// the gate hands one, so the file cap is the one per-submit budget the evidence the obligation
// answers cite spent first (in-session-doer-validation 1.1), else on their own. Null when there is
// nothing to read or nowhere to read it from.
export async function readCited(
  paths: readonly string[],
  worktreeRoot: string | undefined,
  reader?: SubmitReader,
): Promise<WorktreeFileRead[] | null> {
  if (paths.length === 0) return null;
  if (reader !== undefined) return await reader.read(paths);
  return worktreeRoot === undefined ? null : await readWorktreeFiles(worktreeRoot, paths);
}

// One submit's reads (in-session-doer-validation 1.1): every reader of that submit — the
// contract's `prepareGate` (the design's symbol citations) and the capability-level evidence
// step (`judgedGateContext`) — reads through the same one, so the file cap is ONE budget per
// submit, spent in the order the reads are asked for, and a path two of them want is read once
// and counted once. Never throws, like `readWorktreeFiles`.
export interface SubmitReader {
  // Each distinct path once, in the order given; a path read before is answered from what was
  // read then, at no cost to the budget. Past the budget: `over_file_cap`.
  read(relPaths: readonly string[]): Promise<WorktreeFileRead[]>;
  // Everything this reader was asked for so far, by normalised path, in read order.
  reads(): ReadonlyMap<string, WorktreeFileRead>;
  // A reader over the same submit with a file cap of its own (`maxFiles`): what any reader of the
  // submit read is answered from that read, at no cost to either budget; what it opens counts
  // against its own cap only, and what its cap refuses is its own refusal — another reader asking
  // for that path still reads it under its own cap (verified-review-cycle 2.2, `MAX_CLAIM_FILES`).
  budget(maxFiles: number): SubmitReader;
}

export function createSubmitReader(
  worktreeRoot: string,
  limits: WorktreeReadLimits = {},
  changeRequestId?: string,
): SubmitReader {
  const pinned = changeRequestId && pinnedReadFor(changeRequestId);
  const maxBytes = limits.maxBytes ?? MAX_CITED_FILE_BYTES;
  // Every file a reader of this submit opened, by normalised path — never a cap's refusal, which is
  // the refusing reader's own.
  const opened = new Map<string, WorktreeFileRead>();
  // Resolved once, on the first read that needs it.
  let root: Promise<string | null> | null = null;
  const rootOf = (): Promise<string | null> => {
    root ??= realpath(worktreeRoot).catch((error: unknown) => {
      // Every read of this submit is then not checked (`unreadable`).
      getLogger().warn({ err: error }, 'submit_gate.worktree_unresolved');
      return null;
    });
    return root;
  };
  const readPath = async (relPath: string): Promise<WorktreeFileRead> => {
    if (!pinned || !isPinnedPath(relPath) || !isPlainRelative(relPath)) {
      const resolvedRoot = await rootOf();
      return resolvedRoot === null
        ? { path: relPath, content: null, notChecked: 'unreadable' }
        : readOne(resolvedRoot, relPath, maxBytes);
    }
    try {
      const content = await pinned(relPath);
      if (content === null) return { path: relPath, content: null, notChecked: 'absent' };
      if (Buffer.byteLength(content) > maxBytes)
        return { path: relPath, content: null, notChecked: 'oversized' };
      return { path: relPath, content };
    } catch (error) {
      getLogger().warn({ err: error, relPath }, 'submit_gate.pinned_read_failed');
      return { path: relPath, content: null, notChecked: 'unreadable' };
    }
  };
  const readerOf = (maxFiles: number): SubmitReader => {
    // What this reader was asked for, in order, its cap's refusals included.
    const done = new Map<string, WorktreeFileRead>();
    let count = 0;
    return {
      read: async (relPaths) => {
        const unique = [
          ...new Set(relPaths.map((relPath) => normalizeRepoPath(relPath) ?? relPath)),
        ];
        const reads: WorktreeFileRead[] = [];
        for (const relPath of unique) {
          const known = done.get(relPath) ?? opened.get(relPath);
          if (known !== undefined) {
            done.set(relPath, known);
            reads.push(known);
            continue;
          }
          let read: WorktreeFileRead;
          if (count >= maxFiles) {
            read = { path: relPath, content: null, notChecked: 'over_file_cap' };
          } else {
            count += 1;
            read = await readPath(relPath);
            opened.set(relPath, read);
          }
          done.set(relPath, read);
          reads.push(read);
        }
        return reads;
      },
      reads: () => done,
      budget: (cap) => readerOf(cap),
    };
  };
  return readerOf(limits.maxFiles ?? MAX_CITED_FILES);
}

/**
 * The work's files as the run left it (in-session-doer-validation 1.5, 3.1): a listing of the
 * worktree taken at submit — the repo's trackable files, `.gitignore` honoured, as the code map
 * lists them (`listRepoFiles`) — never the snapshot taken before the run. Null when it could not
 * be taken: an empty or unreadable worktree, or one so big the listing is partial. Never throws.
 */
export async function listWorkFiles(worktreeRoot: string): Promise<ReadonlySet<string> | null> {
  const files = await listRepoFiles(worktreeRoot).catch((error: unknown) => {
    // No listing: what the rules would have read off it is not checked.
    getLogger().warn({ err: error }, 'submit_gate.listing_failed');
    return null;
  });
  if (files === null || files.length === 0 || files.length >= MAX_LISTED_FILES) return null;
  return new Set(files.map((relPath) => normalizeRepoPath(relPath) ?? relPath));
}

async function readOne(root: string, relPath: string, maxBytes: number): Promise<WorktreeFileRead> {
  if (!isPlainRelative(relPath)) {
    return { path: relPath, content: null, notChecked: 'outside_worktree' };
  }
  // Resolved through symlinks, so a link pointing out of the worktree is
  // outside it however innocent its own path looks.
  const resolved = await realpath(path.join(root, relPath)).catch(unreadOn(relPath));
  if (resolved instanceof Unread) return resolved.of(relPath);
  // The worktree root itself is not a file of it.
  if (!isInsideRoot(root, resolved, { rootCounts: false })) {
    return { path: relPath, content: null, notChecked: 'outside_worktree' };
  }
  const stats = await stat(resolved).catch(unreadOn(relPath));
  if (stats instanceof Unread) return stats.of(relPath);
  if (stats.isDirectory()) return await directoryRead(resolved, relPath);
  if (!stats.isFile()) return { path: relPath, content: null, notChecked: 'not_a_file' };
  if (stats.size > maxBytes) return { path: relPath, content: null, notChecked: 'oversized' };
  const content = await readFile(resolved, 'utf8').catch(unreadOn(relPath));
  return content instanceof Unread ? content.of(relPath) : { path: relPath, content };
}

// A directory is still `not_a_file` — there are no bytes to check a line or a quote against — and
// carries its entries, so a citation of it can be shown what is there (3.7). A listing that
// fails leaves the entries out, with the read's reason logged.
async function directoryRead(resolved: string, relPath: string): Promise<WorktreeFileRead> {
  const read: WorktreeFileRead = { path: relPath, content: null, notChecked: 'not_a_file' };
  const dirents = await readdir(resolved, { withFileTypes: true }).catch(unreadOn(relPath));
  if (dirents instanceof Unread) return read;
  const names = dirents
    .map((dirent) => (dirent.isDirectory() ? `${dirent.name}/` : dirent.name))
    .toSorted(byCodeUnit);
  if (names.length <= MAX_DIRECTORY_ENTRIES) return { ...read, entries: names };
  return { ...read, entries: names.slice(0, MAX_DIRECTORY_ENTRIES), total: names.length };
}

// Code-unit order: the same on every machine, whatever its locale.
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

// A read that failed, and why: `absent` (ENOENT, ENOTDIR — nothing is at the path) or
// `unreadable` (any other error).
class Unread {
  constructor(readonly reason: 'absent' | 'unreadable') {}

  of(relPath: string): WorktreeFileRead {
    return { path: relPath, content: null, notChecked: this.reason };
  }
}

// A cited file that could not be read is not checked, and says why: a path the model named that is
// not there is `absent` — the model's citation, logged at debug — and any other error is
// `unreadable`, a warning.
function unreadOn(relPath: string): (error: unknown) => Unread {
  return (error) => {
    if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) {
      getLogger().debug({ path: relPath, err: error }, 'submit_gate.file_absent');
      return new Unread('absent');
    }
    getLogger().warn({ path: relPath, err: error }, 'submit_gate.file_unread');
    return new Unread('unreadable');
  };
}

// Non-empty, no NUL, and a repo path (`normalizeRepoPath`: relative, no drive, no `..` segment).
function isPlainRelative(relPath: string): boolean {
  if (relPath === '' || relPath.includes('\0')) return false;
  return normalizeRepoPath(relPath) !== null;
}

/**
 * One file of a run's workspace by its path from the workspace root (model-step-tools 4.1): an
 * intake's checkouts, read through the submit reader's checks (inside the root, a file, under the
 * size cap), each call on its own: no file cap across calls, and the bytes as they are now. Null
 * when it is not there or cannot be read.
 */
export function workspaceFileReader(root: string): (path: string) => Promise<string | null> {
  return async (path) => {
    const [read] = await readWorktreeFiles(root, [path]);
    return read?.content ?? null;
  };
}
