// The merge check's seam (_plans/merge-conflict-with-main.md 1.5, 1.7, 1.8): the executor calls
// it before every activity, beside `assertRedoPrepared`, and the closer before it integrates.
//
//   - The newest redo's update from the target branch conflicted (Open decision A), for every
//     activity: the merge conflict is stored with source `redo` — right is the worktree's head,
//     the point the redo returned to; left is `origin/<target>` as the clone stands, which
//     `prepareRedo` just fetched — and the activity is refused with the uniform reason. When
//     that cannot be read, `assertRedoPrepared` refuses it as before.
//   - An activity that checks (`check`: the final review, the closer): origin is fetched and the
//     target merged into the CR's head (`readBase`, `classifyBase`). `clear` supersedes a stale
//     open merge conflict and lets it run. `conflict` stores the merge conflict with its items,
//     linked to the refused record, its proposal queued, and refuses with
//     "Merge conflict with <target> in <files>". `unknown` stores nothing, clears nothing and
//     refuses with why the check could not be made.
//
// A refusal is a throw: in the executor a failed record carrying the reason, which parks the
// CR on the existing path; the closer turns it into a failed result. A retry finds the same
// merge conflict and keeps it (`IBaseConflicts.open`), so a crash between the write and the
// throw costs nothing.

import { errorMessage } from '@rogo/api-schemas/primitives';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import {
  baseConflictReason,
  COMMITS_LISTED,
  type NewBaseConflict,
} from '../../domain/base-conflict.js';
import { getBaseConflicts } from '../../ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import type { RedoRequest } from '../../ports/RedoRequests.port.js';
import { getRedoRequests } from '../../ports/RedoRequests.port.js';
import { blockingRedo } from '../redo/applied.js';

import { readBase } from './base.js';
import { classifyBase, uncheckedReason } from './check.js';
import { BaseConflictError, BaseUncheckedError } from './errors.js';
import { itemsOf } from './hunks.js';

// How long the check waits for a fetch of origin. Longer than the preview's: an answer read
// from a stale clone is `unknown`, which parks the step.
export const CHECK_FETCH_MS = 30_000;

export interface BaseMergeableInput {
  changeRequestId: string;
  // The record this check would refuse.
  activityRecordId: string;
  activityType: string;
  // The activity checks the target merges before it runs (`needsMergeableBase`, the closer).
  check: boolean;
}

type Found = Pick<
  NewBaseConflict,
  'source' | 'redoRequestId' | 'targetSha' | 'oursSha' | 'commits' | 'commitsTotal' | 'files'
>;

// Stores the merge conflict and refuses the activity with it.
async function raise(cr: ChangeRequest, found: Found, input: BaseMergeableInput): Promise<never> {
  const read = await getGitService().mergeConflicts(
    cr.repositoryId,
    found.oursSha,
    found.targetSha,
  );
  if (read.clean) {
    throw new BaseUncheckedError(
      uncheckedReason(cr.targetBranch, 'the merge check found a conflict its read did not'),
    );
  }
  const items = itemsOf(read.files, { ours: found.oursSha, theirs: found.targetSha });
  const opened = await getBaseConflicts().open(
    {
      ...found,
      changeRequestId: cr.id,
      activityType: input.activityType,
      targetBranch: cr.targetBranch,
    },
    items,
    input.activityRecordId,
  );
  await getCrChangeNotifier().bump(cr.id, 'base_conflict.found');
  throw new BaseConflictError(baseConflictReason(cr.targetBranch, found.files), opened.id);
}

// A redo whose update conflicted: the same merge conflict, when it can be read; else nothing,
// and `assertRedoPrepared` refuses with the redo's own reason.
async function raiseRedo(
  cr: ChangeRequest,
  redo: RedoRequest,
  input: BaseMergeableInput,
): Promise<void> {
  const git = getGitService();
  const [ours, theirs] = await Promise.all([
    git.worktreeHead(cr.repositoryId, cr.id),
    git.headSha(cr.repositoryId, `origin/${cr.targetBranch}`),
  ]);
  if (ours === null || theirs === null) return;
  const check = await git.mergeCheck(cr.repositoryId, ours, theirs);
  if (check.clean) return;
  const ahead = await git.logRange(cr.repositoryId, ours, theirs, COMMITS_LISTED);
  await raise(
    cr,
    {
      source: 'redo',
      redoRequestId: redo.id,
      targetSha: theirs,
      oursSha: ours,
      commits: ahead.commits,
      commitsTotal: ahead.count,
      files: check.conflicts,
    },
    input,
  );
}

export async function assertBaseMergeable(input: BaseMergeableInput): Promise<void> {
  const cr = await getChangeRequestService().findById(input.changeRequestId);
  if (cr === null) return;

  const redo = blockingRedo(await getRedoRequests().list(cr.id));
  if (redo?.outcome === 'update_conflicted') {
    await raiseRedo(cr, redo, input);
    return;
  }
  if (!input.check) return;

  const head = await getGitService().worktreeHead(cr.repositoryId, cr.id);
  let read: Awaited<ReturnType<typeof readBase>>;
  try {
    read = await readBase(cr, {
      from: head,
      fetch: true,
      fetchMs: CHECK_FETCH_MS,
      listed: COMMITS_LISTED,
    });
  } catch (error) {
    const why = errorMessage(error);
    throw new BaseUncheckedError(uncheckedReason(cr.targetBranch, `git failed (${why})`));
  }
  const checked = classifyBase({ head, read, fetchMs: CHECK_FETCH_MS });
  if (checked.result === 'clear') {
    await getBaseConflicts().supersedeOpen(cr.id);
    return;
  }
  if (checked.result === 'unknown') throw new BaseUncheckedError(checked.reason);
  await raise(
    cr,
    {
      source: 'check',
      redoRequestId: null,
      targetSha: checked.targetSha,
      oursSha: checked.oursSha,
      commits: checked.commits,
      commitsTotal: checked.commitsTotal,
      files: checked.files,
    },
    input,
  );
}
