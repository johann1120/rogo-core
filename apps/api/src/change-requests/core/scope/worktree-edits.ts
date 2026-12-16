// Edits a run makes to its worktree through Rogo (model-step-tools 4.3, 7.1): the one owner of
// whether a write is the run's to make. Checked against the running phase's permitted files and
// Rogo's own records (`isPipelineRecord`), inside the worktree; held while a check runs on the
// tree (`check-runs.ts`, 6.2).

/* eslint-disable security/detect-non-literal-fs-filename -- every path is checked inside the worktree */

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { normalizeRepoPath } from '@rogo/api-schemas/primitives';
import { ToolCallRefusedError } from '../../../agent-execution/core/ports/session-tools.js';
import { isAbsence } from '../../../shared/core/domain/absent-on.js';
import { isInsideRoot } from '../../../shared/core/domain/fs-paths.js';
import { isPipelineRecord } from '../domain/pipelineRecords.js';
import type { GeneratedPathProvenance } from '../domain/worktree-path-policy.js';
import type { CrChanges } from './cr-changes.js';
import { type ExactEdit, planExactEdits } from './exact-edits.js';

export interface EditPolicy {
  readonly worktreePath: string;
  // The phase's permitted files (the plan's `files` for the running phase); null: none named.
  readonly permitted: readonly string[] | null;
  readonly provenance: GeneratedPathProvenance;
  // The running check that holds edits, by its id; null when none runs (6.2).
  readonly heldBy?: () => string | null;
}

/** The repository-relative path an edit may write, or the refusal saying why it may not. */
export function editablePath(raw: string, policy: EditPolicy): string {
  const rel = normalizeRepoPath(raw);
  if (rel === null || rel.split('/').includes('..'))
    throw new ToolCallRefusedError(`"${raw}" is not a repository-relative path.`);
  const held = policy.heldBy?.() ?? null;
  if (held !== null)
    throw new ToolCallRefusedError(
      `A check (${held}) is running on this tree: edits wait until it ends — call check_status with its id.`,
    );
  if (isPipelineRecord(rel, policy.provenance))
    throw new ToolCallRefusedError(
      `${rel} is one of Rogo's records: it is written by Rogo, never edited by a step.`,
    );
  if (policy.permitted !== null && !policy.permitted.includes(rel))
    throw new ToolCallRefusedError(
      `${rel} is not one of this phase's files (${policy.permitted.join(', ') || 'none'}).`,
    );
  const target = path.resolve(policy.worktreePath, rel);
  if (!isInsideRoot(policy.worktreePath, target, { rootCounts: false }))
    throw new ToolCallRefusedError(`${rel} resolves outside the worktree.`);
  return rel;
}

export interface RestoredFile {
  readonly path: string;
  // What the file is now: the phase start's content, or gone because it was not there then.
  readonly restored: 'content' | 'removed';
  readonly from: string;
}

/**
 * `rel` put back as it was at the running phase's start (`start`, the branch head while the phase
 * runs — never the change's base, so an earlier phase's commit stays): its content then, or the
 * file removed when it was not there then.
 */
export async function restoreFile(
  raw: string,
  policy: EditPolicy,
  start: string,
  readAt: (ref: string, rel: string) => Promise<string | null>,
): Promise<RestoredFile> {
  const rel = editablePath(raw, policy);
  const target = path.resolve(policy.worktreePath, rel);
  const content = await readAt(start, rel);
  if (content === null) {
    await rm(target, { force: true });
    return { path: rel, restored: 'removed', from: start };
  }
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content, 'utf8');
  return { path: rel, restored: 'content', from: start };
}

// ── edit_files (7.1) ─────────────────────────────────────────────────────────

export type FileEdit = ExactEdit;

export interface EditedFiles {
  readonly files: readonly { path: string; replacements: number }[];
}

// The most edits one call applies.
export const MAX_FILE_EDITS = 50;

/**
 * Exact-match replacements over several files, all applied or none (`planExactEdits`): every path
 * checked as an edit's (`editablePath`) before anything is read or written.
 */
export async function editFiles(
  edits: readonly FileEdit[],
  policy: EditPolicy,
): Promise<EditedFiles> {
  if (edits.length === 0) throw new ToolCallRefusedError('Name at least one edit.');
  if (edits.length > MAX_FILE_EDITS)
    throw new ToolCallRefusedError(`At most ${String(MAX_FILE_EDITS)} edits in one call.`);
  const checked = edits.map((change) => ({ ...change, path: editablePath(change.path, policy) }));
  const plan = await planExactEdits(checked, (rel) =>
    readFile(path.resolve(policy.worktreePath, rel), 'utf8').catch((error: unknown) => {
      // Nothing at the path is the edit's miss, named; any other failure is no miss.
      if (isAbsence(error, ['ENOENT', 'ENOTDIR'])) return null;
      throw error;
    }),
  );
  if (plan.kind === 'missed')
    throw new ToolCallRefusedError(`Nothing was written: ${plan.misses.join('; ')}.`);
  for (const [rel, text] of plan.texts)
    await writeFile(path.resolve(policy.worktreePath, rel), text, 'utf8');
  return { files: [...plan.counts].map(([file, replacements]) => ({ path: file, replacements })) };
}

// ── format_files (7.2) ───────────────────────────────────────────────────────

/** The files `format_files` runs on: the phase's changed files still there, Rogo's records apart. */
export function formattableFilesOf(changes: Pick<CrChanges, 'files'>): string[] {
  return changes.files.filter((file) => file.op !== 'D').map((file) => file.path);
}
