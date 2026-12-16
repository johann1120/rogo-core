// The "writes nothing" guard around a reviewer's check (_plans/pipeline-
// efficiency.md #10): what git sees in the worktree is recorded before the
// run, compared after it, and anything the run changed is put back.
//
// On CR-3 a reviewer's `run_check` ran pnpm in an npm repository and pnpm
// left `pnpm-lock.yaml` and `pnpm-workspace.yaml` in the worktree. The gate
// history's "Now" block lists untracked files, and `phase_committer` commits
// the whole tree, so a check's leftovers become the phase's change. Running
// the repo's own scripts through its own package manager stops that one; this
// is the second line of defence for whatever a script writes.
//
// What "put back" means depends on what the path was before the run:
//   - clean (git showed nothing): an untracked file it created is removed, a
//     committed file it changed or deleted is checked out from HEAD;
//   - already changed (the developer's uncommitted work): its bytes were read
//     before the run and are written back — never checked out, which would
//     throw the developer's change away. A file too big to hold is compared by
//     its git status alone, and reported as not put back if that moved.
// Files git ignores are not the worktree's change and are not looked at, nor are the folders the
// caller keeps (`VerifyOptions.keepWritesUnder`: the base run's CR docs folder, which the design
// steps write into while its checks run).
//
// Paths come from `git status` in a server-issued worktree.
/* eslint-disable security/detect-non-literal-fs-filename */

import { lstat, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isUnder, normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import {
  type GitExecutionClient,
  processGitExecution,
} from '../../../shared/infrastructure/git/GitExecution.js';
import { gitFallback, noteFsFailure } from '../../../shared/infrastructure/git/git-failure.js';
import { SAFE_BARE } from '../../../shared/infrastructure/git/safe-bare.js';
import type { WorktreeWrite } from '../../core/ports/VerificationRunner.port.js';

// What one uncommitted file may cost to hold, and all of them together.
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_TOTAL_BYTES = 16 * 1024 * 1024;
const MAX_BUFFER = 32 * 1024 * 1024;

interface WorktreeSnapshot {
  // Path → porcelain XY, for every path git shows as changed or untracked, outside the kept folders.
  status: Map<string, string>;
  // Repo-relative folders never looked at nor put back.
  keep: readonly string[];
  // The bytes of each of those paths, null when it did not exist. A path
  // missing here was too big to hold.
  contents: Map<string, Buffer | null>;
}

interface GitRun {
  cwd: string;
  env: NodeJS.ProcessEnv;
  execution?: GitExecutionClient;
}

// Null when the worktree's status cannot be read (not a git checkout): the
// run then goes unguarded rather than not at all.
export async function snapshotWorktree(
  run: GitRun,
  keep: readonly string[] = [],
): Promise<WorktreeSnapshot | null> {
  const status = await readStatus(run, keep).catch(
    gitFallback(null, {
      op: 'writeGuard.snapshot.status',
      notARepositoryIsAbsent: true,
      extra: { worktreePath: run.cwd },
    }),
  );
  if (status === null) return null;
  const contents = new Map<string, Buffer | null>();
  let budget = MAX_TOTAL_BYTES;
  for (const rel of [...status.keys()].toSorted((a, b) => a.localeCompare(b))) {
    const held = await readHeld(run.cwd, rel, Math.min(MAX_FILE_BYTES, budget));
    if (held === undefined) continue;
    contents.set(rel, held);
    budget -= held?.length ?? 0;
  }
  return { status, contents, keep };
}

// Every path the run wrote, each put back if it can be. Never throws: a path
// that cannot be restored is reported `undone: false`, and a status that can
// no longer be read reports nothing.
export async function undoWorktreeWrites(
  run: GitRun,
  before: WorktreeSnapshot,
): Promise<WorktreeWrite[]> {
  const after = await readStatus(run, before.keep).catch(
    gitFallback(null, {
      op: 'writeGuard.undo.status',
      notARepositoryIsAbsent: true,
      extra: { worktreePath: run.cwd },
    }),
  );
  if (after === null) return [];
  const paths = new Set([...before.status.keys(), ...after.keys()]);
  const writes: WorktreeWrite[] = [];
  for (const rel of [...paths].toSorted((a, b) => a.localeCompare(b))) {
    const was = before.status.get(rel);
    const now = after.get(rel);
    const write =
      was === undefined
        ? await undoOnClean(run, rel, now)
        : await undoOnChanged(run, rel, before, was, now);
    if (write !== null) writes.push(write);
  }
  return writes;
}

// The path was clean before the run; `now` is what git shows after it.
async function undoOnClean(
  run: GitRun,
  rel: string,
  now: string | undefined,
): Promise<WorktreeWrite | null> {
  if (now === undefined) return null;
  if (now === '??' || now.startsWith('A')) {
    const undone = await attempt(rel, async () => {
      if (now.startsWith('A')) await git(run, ['rm', '-q', '--cached', '--', rel]);
      await removeFile(run.cwd, rel);
    });
    return { path: rel, change: 'created', undone };
  }
  const undone = await attempt(rel, () => git(run, ['checkout', 'HEAD', '--', rel]));
  return { path: rel, change: now.includes('D') ? 'deleted' : 'modified', undone };
}

// The path was already changed before the run (uncommitted work): put its
// bytes back when the run touched them.
async function undoOnChanged(
  run: GitRun,
  rel: string,
  before: WorktreeSnapshot,
  was: string,
  now: string | undefined,
): Promise<WorktreeWrite | null> {
  if (!before.contents.has(rel)) {
    // Too big to hold: only its status can say it moved.
    return now === was ? null : { path: rel, change: 'modified', undone: false };
  }
  const held = before.contents.get(rel) ?? null;
  const current = (await readHeld(run.cwd, rel, Number.POSITIVE_INFINITY)) ?? null;
  if (sameBytes(held, current)) return null;
  if (held === null) {
    const undone = await attempt(rel, () => removeFile(run.cwd, rel));
    return { path: rel, change: 'created', undone };
  }
  const undone = await attempt(rel, async () => {
    // The run may have removed the folder with the file.
    await mkdir(path.dirname(path.join(run.cwd, rel)), { recursive: true });
    await writeFile(path.join(run.cwd, rel), held);
  });
  return { path: rel, change: current === null ? 'deleted' : 'modified', undone };
}

async function readStatus(run: GitRun, keep: readonly string[]): Promise<Map<string, string>> {
  const out = await git(run, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const status = parsePorcelainZ(out);
  // A kept folder is a folder: one that names the root (or no repo path) keeps nothing.
  const folders = keep.filter((folder) => (normalizeRepoPath(folder) ?? '') !== '');
  if (folders.length === 0) return status;
  return new Map([...status].filter(([rel]) => !folders.some((folder) => isUnder(rel, folder))));
}

// `XY path\0`, and for a rename or copy `XY new\0old\0`. The old path of a
// rename is not a path the worktree holds, so it is skipped.
function parsePorcelainZ(out: string): Map<string, string> {
  const status = new Map<string, string>();
  const records = out.split('\0');
  let skipNext = false;
  for (const record of records) {
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (record.length < 4) continue;
    const xy = record.slice(0, 2);
    status.set(record.slice(3), xy);
    skipNext = xy.startsWith('R') || xy.startsWith('C');
  }
  return status;
}

// The file's bytes; null when there is no file; undefined when it is not a
// regular file or is bigger than `limit` — not held.
async function readHeld(
  cwd: string,
  rel: string,
  limit: number,
): Promise<Buffer | null | undefined> {
  const abs = path.join(cwd, rel);
  let size: number;
  try {
    const stats = await lstat(abs);
    if (!stats.isFile()) return undefined;
    size = stats.size;
  } catch (error) {
    // Not there is the answer "no file"; anything else is logged and read the same, as before.
    noteFsFailure(error, { op: 'writeGuard.readHeld.lstat', path: abs });
    return null;
  }
  if (size > limit) return undefined;
  return readFile(abs);
}

function sameBytes(a: Buffer | null, b: Buffer | null): boolean {
  if (a === null || b === null) return a === b;
  return a.equals(b);
}

// Removes the file, then the directories it leaves empty, up to the worktree.
async function removeFile(cwd: string, rel: string): Promise<void> {
  await rm(path.join(cwd, rel), { force: true });
  let dir = path.dirname(rel);
  while (dir !== '.' && dir !== '') {
    const emptied = await rmdir(path.join(cwd, dir)).then(
      () => true,
      // silent-catch-ok: probe — a directory that still has entries is where the climb stops
      () => false,
    );
    if (!emptied) break;
    dir = path.dirname(dir);
  }
}

// A path that cannot be put back is reported `undone: false`; the line says why.
async function attempt(rel: string, action: () => Promise<unknown>): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    getLogger().warn({ path: rel, err: error }, 'write_guard.restore.failed');
    return false;
  }
}

async function git(run: GitRun, args: string[]): Promise<string> {
  const config = SAFE_BARE.config.flatMap((c) => ['-c', c]);
  const { stdout } = await (run.execution ?? processGitExecution).execFile([...config, ...args], {
    cwd: run.cwd,
    env: run.env,
    maxBuffer: MAX_BUFFER,
  });
  return stdout;
}
