import { recordBranchHead } from '../branch-head.js';
// The merge a person's decisions make (_plans/merge-conflict-with-main.md 4.2, 4.3): the one writer
// of a merge conflict's merge, called by the merge route after **Merge and resume**, every
// conflict decided (Open decision G). Git is reached only through `IGitService`.
//
//   1. The change request is parked on this merge conflict, and every conflict is decided.
//   2. The merge is written on the CR worktree's head as it is now: the conflicts that head
//      leaves with the stored target sha (`mergeConflicts`) must be the stored ones — the
//      decisions are about exactly those — each file composed from its decisions
//      (`resolve.ts`), the merge of the stored target sha committed (`commitMergeResolution`),
//      which aborts on a path left unmerged. The head may have moved since the check by a commit
//      that leaves the same conflicts: the closer's refusal is delivered as a commit of its step
//      folder after the check (`failed.md`), so a close-time head is never the checked one. A
//      branch that moved in a way that changes the conflicts is refused, to be checked again.
//      A head that is already this merge — a merge of the stored target sha under the message
//      this writes — was written by an earlier attempt that stopped after it: it goes on from
//      the push.
//   3. The CR branch is pushed and its base recorded at the target sha.
//   4. A redo's merge conflict completes its redo (Open decision A): the request stamped as
//      `prepareRedo` would have stamped it had its update merged.
//   5. The merge conflict resolved, the merge on the record (`cr.merge_resolved`), the CR bumped.
//
// Every part after the commit is repeatable — the push is a no-op once origin has it, the base
// and the redo's stamps write the same values, the resolve is conditional — so a repeat after a
// crash anywhere does the rest. The route then sends Resume: the parked step runs again on the
// merged branch, and its check passes because the head now holds the target sha.

import { capList, fitPayload } from '@rogo/audit-events';
import { getLogger } from '../../../../logger.js';
import { getRepositoryService } from '../../../../organization/core/ports/RepositoryService.port.js';
import { emitAudit } from '../../../../platform/core/ports/AuditEmitter.port.js';
import { withRunContext } from '../../../../run-context.js';
import { actorFromId, actorName } from '../../../../shared/core/domain/actor.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import type {
  BaseConflictItem,
  BaseConflictWithItems,
  NewBaseConflictItem,
} from '../../domain/base-conflict.js';
import { gitLimitsForCr } from '../../domain/git-limits.js';
import { getActivityRecordRepository } from '../../ports/ActivityRecordRepository.port.js';
import { getBaseConflicts } from '../../ports/BaseConflicts.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../../ports/CrChangeNotifier.port.js';
import { getPhaseService } from '../../ports/PhaseService.port.js';
import { getRedoRequests } from '../../ports/RedoRequests.port.js';
import { completeConflictedRedo } from '../redo/prepare-redo.js';

import { conflictKey } from './contract.js';
import { openNamed, parkedOn } from './decide.js';
import {
  BaseConflictChangedError,
  NotParkedOnBaseConflictError,
  UndecidedConflictsError,
} from './errors.js';
import { itemsOf, type MarkerLabels } from './hunks.js';
import { resolvedPaths } from './resolve.js';

export interface ApplyMergeInput {
  changeRequestId: string;
  baseConflictId: string;
  // `actorId` of who pressed Merge and resume.
  by: string;
}

export interface AppliedMerge {
  mergeSha: string;
  // The CR head the merge was written on: its first parent.
  onto: string;
  // An earlier attempt had written the merge already; this one went on from the push.
  repeated: boolean;
  // Uncommitted changes to files the merge wrote, which its version replaced
  // (`IGitService.commitMergeResolution`).
  setAside: readonly string[];
}

// One merge at a time per change request in this process: a second click waits for the first,
// then finds the merge conflict resolved.
const inFlight = new Map<string, Promise<unknown>>();

function oneAtATime<T>(changeRequestId: string, work: () => Promise<T>): Promise<T> {
  const before = inFlight.get(changeRequestId) ?? Promise.resolve();
  const run = before.then(work, work);
  const settled = run.then(
    () => null,
    // silent-catch-ok: the tail only orders the next run; the caller sees the failure through `run`
    () => null,
  );
  inFlight.set(changeRequestId, settled);
  void settled.then(() => {
    if (inFlight.get(changeRequestId) === settled) inFlight.delete(changeRequestId);
  });
  return run;
}

function short(sha: string): string {
  return sha.slice(0, 12);
}

// What the merge must leave, per conflict, compared with what was stored. Also what a proposal's
// preview checks first (`resolution.ts`): decisions are about exactly the stored conflicts.
export function sameConflicts(
  stored: readonly BaseConflictItem[],
  found: readonly NewBaseConflictItem[],
) {
  if (stored.length !== found.length) return false;
  return stored.every((item, i) => {
    const other = found.at(i);
    return (
      item.ordinal === other?.ordinal &&
      item.path === other.path &&
      item.kind === other.kind &&
      item.why === other.why &&
      item.left === other.left &&
      item.right === other.right &&
      item.base === other.base &&
      item.startLine === other.startLine
    );
  });
}

// What the merge commit's message opens with; the rest names who decided.
function messagePrefix(
  cr: ChangeRequest,
  merge: Pick<BaseConflictWithItems, 'targetBranch'>,
): string {
  return `rogo: merge ${merge.targetBranch} into CR-${String(cr.crNumber)} — `;
}

// The head when it is this merge, written by an earlier attempt: a merge of the stored target
// sha under the message this writes. Its first parent, or null.
async function earlierMerge(
  cr: ChangeRequest,
  merge: BaseConflictWithItems,
  head: string,
): Promise<string | null> {
  const git = getGitService();
  const parents = await git.commitParents(cr.repositoryId, head);
  if (parents?.length !== 2 || parents[1] !== merge.targetSha) return null;
  const info = await git.commitInfo(cr.repositoryId, head);
  return info?.message.startsWith(messagePrefix(cr, merge)) === true ? (parents[0] ?? null) : null;
}

// A person by their sub, a System by its name, a person through a model "<person> via chat".
function nameOf(actorIdValue: string): string {
  return actorName(actorFromId(actorIdValue));
}

export function mergeMessage(cr: ChangeRequest, merge: BaseConflictWithItems): string {
  const deciders = [...new Set(merge.items.map((i) => nameOf(i.decision?.by ?? 'unknown')))];
  const k = merge.items.length;
  return `${messagePrefix(cr, merge)}${String(k)} ${k === 1 ? 'conflict' : 'conflicts'} decided by ${deciders.join(', ')}`;
}

// 2: the merge written in the CR worktree, or found written.
async function writeMerge(cr: ChangeRequest, merge: BaseConflictWithItems): Promise<AppliedMerge> {
  const git = getGitService();
  const head = await git.worktreeHead(cr.repositoryId, cr.id);
  if (head === null) {
    throw new BaseConflictChangedError('The change request has no worktree to merge in.');
  }
  const onto = await earlierMerge(cr, merge, head);
  if (onto !== null) return { mergeSha: head, onto, repeated: true, setAside: [] };
  const labels: MarkerLabels = { ours: head, theirs: merge.targetSha };
  const read = await git.mergeConflicts(cr.repositoryId, head, merge.targetSha);
  if (read.clean || !sameConflicts(merge.items, itemsOf(read.files, labels))) {
    const moved =
      head === merge.oursSha
        ? 'The merge no longer leaves the conflicts that were decided.'
        : `The branch moved from ${short(merge.oursSha)} to ${short(head)} since the merge conflict was found, and no longer leaves the conflicts that were decided.`;
    throw new BaseConflictChangedError(`${moved} Run the check again (Resume), or Redo.`);
  }
  const written = await git.commitMergeResolution(
    cr.repositoryId,
    cr.id,
    merge.targetSha,
    resolvedPaths(read.files, merge.items, labels),
    mergeMessage(cr, merge),
  );
  if (!written.merged) {
    throw new BaseConflictChangedError(
      `The decisions left ${written.conflicts.join(', ')} unmerged; nothing was written. Read the merge conflict again.`,
    );
  }
  return { mergeSha: written.sha, onto: head, repeated: false, setAside: written.setAside ?? [] };
}

// 4: a redo whose update conflicted, completed as its update would have completed it. The
// phases are left alone when the workflow already ran the phases step again — its first refused
// step was inside a phase — since the phases it synthesized are the redo's own.
async function completeRedo(merge: BaseConflictWithItems): Promise<void> {
  if (merge.source !== 'redo' || merge.redoRequestId === null) return;
  const requests = getRedoRequests();
  const request = await requests.findById(merge.redoRequestId);
  if (request === null) return;
  const refused = new Set(merge.recordIds);
  const records = await getActivityRecordRepository().listForChangeRequest(merge.changeRequestId);
  const phasesRerun = records.some((r) => refused.has(r.id) && r.phaseId !== null);
  await completeConflictedRedo(
    request,
    { baseAfter: merge.targetSha, phasesRerun },
    {
      requests,
      phases: getPhaseService(),
      changeRequests: getChangeRequestService(),
      crChanges: getCrChangeNotifier(),
    },
  );
}

function audit(merge: BaseConflictWithItems, applied: AppliedMerge, by: string): void {
  const decisions = capList(
    merge.items.map((item) => ({
      conflict: conflictKey(item.ordinal),
      path: item.path,
      outcome: item.decision?.outcome ?? 'right',
      by: item.decision?.by ?? 'unknown',
    })),
    100,
  );
  emitAudit({
    type: 'cr.merge_resolved',
    subject: { changeRequestId: merge.changeRequestId },
    payload: fitPayload(
      {
        baseConflictId: merge.id,
        source: merge.source,
        activityType: merge.activityType,
        targetBranch: merge.targetBranch,
        targetSha: merge.targetSha,
        oursSha: applied.onto,
        mergeSha: applied.mergeSha,
        by,
        repeated: applied.repeated,
        decisions: decisions.items,
        decisionsTotal: decisions.total,
        ...(applied.setAside.length > 0 && { setAside: capList(applied.setAside, 50).items }),
      },
      ['decisions'],
    ),
  });
}

async function apply(input: ApplyMergeInput): Promise<AppliedMerge | null> {
  const cr = await getChangeRequestService().findById(input.changeRequestId);
  if (cr === null) return null;
  // 1.
  const merge = await openNamed(cr.id, input.baseConflictId);
  if (!(await parkedOn(cr.id, merge.id))) {
    throw new NotParkedOnBaseConflictError(
      'This change request is not parked on this merge conflict, so nothing would run on its merge. Read it again.',
    );
  }
  const undecided = merge.items.filter((item) => item.decision === null).length;
  if (undecided > 0) throw new UndecidedConflictsError(undecided);
  if (cr.featureBranchName === null) {
    throw new BaseConflictChangedError('The change request has no branch to merge on.');
  }
  // 2.
  const applied = await writeMerge(cr, merge);
  await recordBranchHead(cr.id, { headSha: applied.mergeSha, baseSha: merge.targetSha });
  // 3.
  const repo = await getRepositoryService().findById(cr.repositoryId);
  if (repo === null) throw new Error(`repository ${cr.repositoryId} not found`);
  const gitLimits = await gitLimitsForCr(cr.id);
  await getGitService().pushBranch(cr.repositoryId, repo.repoUrl, cr.featureBranchName, {
    retry: gitLimits.push,
  });
  getLogger().info(
    {
      baseConflictId: merge.id,
      branch: cr.featureBranchName,
      targetBranch: merge.targetBranch,
      targetSha: merge.targetSha,
      before: applied.onto,
      after: applied.mergeSha,
      repeated: applied.repeated,
      setAside: applied.setAside.length,
      by: input.by,
    },
    'base_conflict.applied',
  );
  await getChangeRequestService().recordBaseSha(cr.id, merge.targetSha);
  // 4.
  await completeRedo(merge);
  // 5.
  const resolved = await getBaseConflicts().resolve(merge.id, applied.mergeSha, input.by);
  if (!resolved) {
    const now = await getBaseConflicts().get(merge.id);
    if (now?.status !== 'resolved') {
      throw new BaseConflictChangedError(
        'The merge conflict was replaced while it was merged. Read it again.',
      );
    }
  }
  audit(merge, applied, input.by);
  await getCrChangeNotifier().bump(cr.id, 'base_conflict.resolved');
  return applied;
}

/**
 * Writes the merge of a change request's merge conflict once every conflict is decided, pushes
 * it, records the base and resolves the merge conflict — completing its redo when it came from
 * one. Null when there is no such change request. The caller resumes the parked step.
 */
export function applyMergeResolution(input: ApplyMergeInput): Promise<AppliedMerge | null> {
  return withRunContext({ changeRequestId: input.changeRequestId }, () =>
    oneAtATime(input.changeRequestId, () => apply(input)),
  );
}
