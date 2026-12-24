import { getLogger } from '../../../logger.js';
import type { TreeChange } from '../../../shared/core/ports/GitService.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { isReviewableChange } from '../domain/worktree-path-policy.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { DeliveredTreeTarget } from '../review-protocol/delivered-tree.js';
import { deliveryExclusionOf } from '../review-protocol/delivered-tree.js';
import { runningPhaseStart } from './cr-changes.js';

export interface PhaseWork {
  readonly from: string;
  readonly tree: string;
  readonly changes: readonly TreeChange[];
}

export async function runningPhaseWork(target: DeliveredTreeTarget): Promise<PhaseWork | null> {
  try {
    const cr = await getChangeRequestService().findById(target.changeRequestId);
    if (cr === null) return null;
    const git = getGitService();
    const from = await runningPhaseStart(cr, git);
    if (from === null) return null;
    const exclude = await deliveryExclusionOf({ ...target, repositoryId: cr.repositoryId });
    const tree = await git.snapshotWorkingTree(target.worktreePath, { exclude });
    const changes = await git.diffTrees(target.worktreePath, from, tree);
    return { from, tree, changes: reviewable(changes) };
  } catch (error) {
    getLogger().warn(
      { changeRequestId: target.changeRequestId, err: error },
      'scope.phase_work_unreadable',
    );
    return null;
  }
}

function reviewable(changes: readonly TreeChange[]): TreeChange[] {
  return changes.filter((change) => isReviewableChange(change.path));
}
