// The trees that stand for a worktree-writing doer's delivery (plan-review-on-the-shared-doer-
// reviewer-base 4.3), each taken with the one delivery-only exclusion set (`core/domain/delivery-
// only-paths.ts`): the delivered tree the executor and finalize pin on a record
// (`delivered.deliveredTree`, marked `delivered.treeExclusion`), and the tree a reviewer is
// dispatched on, which the Staleness service (`doer-reviewer/delivery.ts` `reviewStalenessOf`)
// compares with it. The engine reaches the second through its review protocol ports
// (`deliveredTreePort`, `engine-ports.ts`), never through a registry.
//
// The set reads the repository's settings (its checks env file's placement); settings that cannot
// be read leave out the default placement, logged — the file is git-ignored or not placed, so it
// is in no tree either way.

import { errorMessage } from '@rogo/api-schemas/primitives';

import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import type { TreeUnderReview } from '../doer-reviewer/delivery.js';
import { DELIVERY_TREE_EXCLUSION, deliveryOnlyPaths } from '../domain/delivery-only-paths.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { exportProvenanceOf } from './export-provenance.js';

/** The worktree a delivery's tree is taken of, and whose settings name its env file. */
export interface DeliveredTreeTarget {
  readonly changeRequestId: string;
  readonly worktreePath: string;
  // The CR docs folder, absolute.
  readonly crDocsDir: string;
  // The repository, when the caller holds its id; else read off the change request.
  readonly repositoryId?: string | null;
}

/** The delivery-only paths of a worktree, relative to it (`deliveryOnlyPaths`). */
export async function deliveryExclusionOf(target: DeliveredTreeTarget): Promise<string[]> {
  const [settings, provenance] = await Promise.all([
    repositorySettingsOf(target),
    exportProvenanceOf(target),
  ]);
  return deliveryOnlyPaths({
    worktreePath: target.worktreePath,
    crDocsDir: target.crDocsDir,
    settings,
    provenance,
  });
}

/**
 * A delivery's tree, taken with the exclusion set and pinned under its record
 * (`snapshotDeliveredTree`), with the set's marker: what the record's `delivered` holds. Throws
 * what the git service throws.
 */
export async function pinDeliveredTree(
  target: DeliveredTreeTarget,
  recordId: string,
): Promise<{ deliveredTree: string; treeExclusion: string }> {
  const exclude = await deliveryExclusionOf(target);
  const deliveredTree = await getGitService().snapshotDeliveredTree(
    target.worktreePath,
    target.changeRequestId,
    recordId,
    { exclude },
  );
  return { deliveredTree, treeExclusion: DELIVERY_TREE_EXCLUSION };
}

/**
 * The tree a reviewer is dispatched on: the worktree now, with the exclusion set — or why it could
 * not be taken (logged). Never throws.
 */
export async function treeUnderReviewOf(target: DeliveredTreeTarget): Promise<TreeUnderReview> {
  try {
    const exclude = await deliveryExclusionOf(target);
    const tree = await getGitService().snapshotWorkingTree(target.worktreePath, { exclude });
    return { tree, exclusion: DELIVERY_TREE_EXCLUSION };
  } catch (error) {
    getLogger().warn(
      { changeRequestId: target.changeRequestId, err: error },
      'review_protocol.tree_under_review_unavailable',
    );
    return { unreadable: errorMessage(error) };
  }
}

/** What the engine reads of a delivery's trees (`ReviewProtocolPorts.deliveredTrees`). */
export interface DeliveredTreePort {
  // The delivery-only paths a revise's tree now is taken without, as its base's was.
  exclusionOf(target: DeliveredTreeTarget): Promise<readonly string[]>;
  // The tree a reviewer is dispatched on.
  underReview(target: DeliveredTreeTarget): Promise<TreeUnderReview>;
}

/** The port over the process's git and repository services. */
export function deliveredTreePort(): DeliveredTreePort {
  return { exclusionOf: deliveryExclusionOf, underReview: treeUnderReviewOf };
}

// The repository's settings; `{}` (the default env file placement) when they cannot be read.
async function repositorySettingsOf(target: DeliveredTreeTarget): Promise<Record<string, unknown>> {
  try {
    const cr =
      target.repositoryId == null
        ? await getChangeRequestService().findById(target.changeRequestId)
        : null;
    const repositoryId = target.repositoryId ?? cr?.repositoryId ?? null;
    if (repositoryId === null) return {};
    const repo = await getRepositoryService().findById(repositoryId);
    return repo?.settings ?? {};
  } catch (error) {
    getLogger().warn(
      { changeRequestId: target.changeRequestId, err: error },
      'review_protocol.delivery_exclusion_settings_unread',
    );
    return {};
  }
}
