// The takeover proof (_plans/mvp-rework/01-session-resume.md, Decision 1, layer 3): before a
// drive takes over a lease that EXPIRED — never one released cleanly — it checks that the
// session's transcript has stopped moving. It snapshots (path, size, mtime) of every file the
// harness names, RECURSING into directories (dsh and Grok name their session folder, and an
// append to a file inside does not change the folder's own size or mtime), waits, and snapshots
// again. Any change means a writer is still alive — a stalled leash, a harness child that left
// its process group — and the takeover is refused (fail closed; the next acquire tries again).
//
// A path that is not there is `missing`, as it always was. A path that cannot be read for any
// other reason — a permission, no file handles left — is `unreadable`, and an unreadable path is
// never settled: it cannot be shown to have stopped moving (run-logging 3.4; before, a failed
// `stat` read as missing and a failed `readdir` as empty, so a live transcript could look settled).

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { getLogger } from '../../../../logger.js';
import { errorCodeOf, isAbsence } from '../../../../shared/core/domain/absent-on.js';

type Snapshot = Map<string, string>;

const UNREADABLE = 'unreadable';

// The two reads a snapshot makes; the specs' seam.
export interface SnapshotFs {
  stat(target: string): Promise<{ isDirectory(): boolean; size: number; mtimeMs: number }>;
  readdir(target: string): Promise<string[]>;
}

// eslint-disable-next-line security/detect-non-literal-fs-filename -- a harness's own transcript path.
const nodeFs: SnapshotFs = { stat: (target) => stat(target), readdir: (target) => readdir(target) };

function unreadable(target: string, error: unknown): string {
  getLogger().debug(
    { err: error, path: target, code: errorCodeOf(error) ?? null },
    'session.transcript_settle.unreadable',
  );
  return UNREADABLE;
}

async function snapshotInto(
  target: string,
  into: Snapshot,
  depth: number,
  fs: SnapshotFs,
): Promise<void> {
  let info: Awaited<ReturnType<SnapshotFs['stat']>>;
  try {
    info = await fs.stat(target);
  } catch (error: unknown) {
    into.set(target, isAbsence(error) ? 'missing' : unreadable(target, error));
    return;
  }
  if (!info.isDirectory()) {
    into.set(target, `${String(info.size)}:${String(info.mtimeMs)}`);
    return;
  }
  into.set(target, 'dir');
  if (depth > 8) return;
  let names: string[];
  try {
    names = await fs.readdir(target);
  } catch (error: unknown) {
    // A folder gone between the stat and the read is gone; any other failure is unreadable.
    into.set(target, isAbsence(error) ? 'missing' : unreadable(target, error));
    return;
  }
  for (const name of names.toSorted((a, b) => a.localeCompare(b))) {
    await snapshotInto(path.join(target, name), into, depth + 1, fs);
  }
}

export async function snapshotTranscript(
  files: readonly string[],
  fs: SnapshotFs = nodeFs,
): Promise<Snapshot> {
  const into: Snapshot = new Map();
  for (const file of files) await snapshotInto(file, into, 0, fs);
  return into;
}

// What moved between two snapshots: a file whose size or mtime changed, one that appeared, one
// that went.
export function movedBetween(before: Snapshot, after: Snapshot): string[] {
  const moved = new Set<string>();
  for (const [file, mark] of after) {
    if (before.get(file) !== mark || mark === UNREADABLE) moved.add(file);
  }
  for (const [file, mark] of before) {
    if (!after.has(file) || mark === UNREADABLE) moved.add(file);
  }
  return [...moved].toSorted((a, b) => a.localeCompare(b));
}

export interface SettleResult {
  readonly settled: boolean;
  // The files that moved during the wait; empty when settled.
  readonly moved: readonly string[];
}

// Snapshot, wait `settleMs`, snapshot again. No files named: nothing to watch, settled.
export async function transcriptSettled(
  files: readonly string[],
  settleMs: number,
  wait: (ms: number) => Promise<unknown> = (ms) => sleep(ms),
  fs: SnapshotFs = nodeFs,
): Promise<SettleResult> {
  if (files.length === 0) return { settled: true, moved: [] };
  const before = await snapshotTranscript(files, fs);
  await wait(settleMs);
  const after = await snapshotTranscript(files, fs);
  const moved = movedBetween(before, after);
  return { settled: moved.length === 0, moved };
}
