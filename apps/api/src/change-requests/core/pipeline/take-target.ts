// A change request's branch takes the latest target branch in (`takesTargetFirst` on the activity
// definition) before each run of a doer that comes before the build, so it designs and plans on
// the code as it is now. A fast-forward when the branch is behind the target, else a merge commit:
// whatever the branch already carries (an approval's kept records — `_rogo/decisions/*`, policy
// files — or a redo's earlier merge of the target) stays, and the target comes in beside it. What
// the branch holds is never classified: only a merge that really conflicts stops it.
//
// Hard, never soft: git failing (a fetch, a read) throws, and the system activity's retry policy
// tries again; a branch that cannot be brought up — no branch, no worktree, no target on origin, a
// conflicting merge — is `blocked` with the reason, and the workflow parks the step on it. A doer
// never runs on a base it was meant to leave.
import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { ChangeRequestNotFoundError } from '../../../shared/core/domain/errors.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { takesTargetFirst } from '../activities/activity-types.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { ICrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import { recordBranchHead } from './branch-head.js';

export interface TakeTargetInput {
  changeRequestId: string;
  // The doer about to run: only a type that declares `takesTargetFirst` takes the target.
  activityType: string;
}

export type TakeTargetResult =
  | { kind: 'not_asked' }
  | { kind: 'current'; targetSha: string }
  | { kind: 'updated'; targetSha: string; headSha: string }
  | { kind: 'blocked'; reason: string };

type BringGit = Pick<IGitService, 'mergeBase' | 'fastForwardWorktree' | 'mergeIntoWorktree'>;

export interface TakeTargetDeps {
  git: BringGit & Pick<IGitService, 'ensureBareClone' | 'headSha' | 'worktreeHead'>;
  changeRequests: Pick<IChangeRequestService, 'findById' | 'recordBaseSha'>;
  repositories: Pick<IRepositoryService, 'findById'>;
  crChanges: Pick<ICrChangeNotifier, 'bump'>;
  crStore: ICrStore;
}

export const TAKE_TARGET_FETCH_MS = 30_000;

export type Brought = { moved: true; headSha: string } | { moved: false; conflicts: string[] };

// Brings a head to `targetSha`: a fast-forward when the head is behind it, else a merge commit
// (the head carries commits the target does not have). The one way both callers move a branch.
export async function bringToTarget(
  git: BringGit,
  at: { repositoryId: string; crId: string; head: string; targetSha: string; message: string },
): Promise<Brought> {
  if ((await git.mergeBase(at.repositoryId, at.head, at.targetSha)) === at.head) {
    const headSha = await git.fastForwardWorktree(at.repositoryId, at.crId, at.targetSha);
    return { moved: true, headSha };
  }
  const merged = await git.mergeIntoWorktree(at.repositoryId, at.crId, at.targetSha, at.message);
  return merged.merged
    ? { moved: true, headSha: merged.sha }
    : { moved: false, conflicts: merged.conflicts };
}

function blocked(target: string, why: string): TakeTargetResult {
  return { kind: 'blocked', reason: `Could not take in the latest ${target}: ${why}.` };
}

export async function takeTarget(
  input: TakeTargetInput,
  deps: TakeTargetDeps,
): Promise<TakeTargetResult> {
  if (!takesTargetFirst(input.activityType)) return { kind: 'not_asked' };
  const cr = await deps.changeRequests.findById(input.changeRequestId);
  if (cr === null) throw new ChangeRequestNotFoundError(input.changeRequestId);
  const target = cr.targetBranch;
  if (cr.featureBranchName === null) return blocked(target, 'the change request has no branch');
  const repo = await deps.repositories.findById(cr.repositoryId);
  if (repo === null) return blocked(target, 'its repository is missing');
  await withTimeout(deps.git.ensureBareClone(repo.id, repo.repoUrl), TAKE_TARGET_FETCH_MS);
  const targetSha = await deps.git.headSha(repo.id, `origin/${target}`);
  if (targetSha === null) return blocked(target, `origin has no ${target}`);
  const head = await deps.git.worktreeHead(repo.id, cr.id);
  if (head === null) return blocked(target, 'the change request has no worktree');
  if (head === targetSha || (await deps.git.mergeBase(repo.id, head, targetSha)) === targetSha)
    return { kind: 'current', targetSha };
  const brought = await bringToTarget(deps.git, {
    repositoryId: repo.id,
    crId: cr.id,
    head,
    targetSha,
    message: `rogo: update CR-${String(cr.crNumber)} from ${target} before ${input.activityType}`,
  });
  if (!brought.moved)
    return blocked(target, `the update conflicted in ${brought.conflicts.join(', ')}`);
  // Head and base together, head first: every scored snapshot then reads a matching pair
  // (`recordBranchHead`). Nothing is pushed: before the build the branch is Rogo's alone, and the
  // first phase's push carries it.
  await recordBranchHead(cr.id, { headSha: brought.headSha, baseSha: targetSha }, deps.crStore);
  await deps.changeRequests.recordBaseSha(cr.id, targetSha);
  await deps.crChanges.bump(cr.id, 'cr.details');
  getLogger().info(
    {
      changeRequestId: cr.id,
      activityType: input.activityType,
      from: head,
      targetSha,
      headSha: brought.headSha,
    },
    'cr.base_taken',
  );
  return { kind: 'updated', targetSha, headSha: brought.headSha };
}
