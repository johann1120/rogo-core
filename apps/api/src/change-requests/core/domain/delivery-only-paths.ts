// The paths of a worktree that are no part of what a doer delivered (plan-review-on-the-shared-
// doer-reviewer-base 4.3): named once, and left out of every tree that stands for a delivery — the
// tree the executor and finalize pin as a record's `delivered.deliveredTree`, the tree a reviewer
// is dispatched on, and a revise's tree now. A check fingerprint leaves out the same docs folder
// but not the checks environment or decision exports, which a check can read
// (`check-fingerprint.ts` `deliveryArtifactPaths`).
//
// Rogo writes these between a delivery and the verdict on it, and none of it is the doer's work:
//   - the change request's docs folder, whole — the step trail (`steps/`: each step's copies,
//     `output.md`, a checkpoint diff), the developer's `implementation/changes.md`,
//     the reviewers' own documents (`implementation/code-review.md`, a design review's), the plan
//     file `report_step` updates;
//   - the repository's checks env file, which `local_verification` places at
//     `settings.verification.envPath` (`placeRepoEnv`, `infrastructure/git/repo-env.ts`) — git
//     ignores it or it is not placed, so it is in no tree either way; it is named so that stays
//     true whatever the repository's ignore file says.
//
// A tree taken with this set is marked with `DELIVERY_TREE_EXCLUSION` (`delivered.treeExclusion`).
// A tree taken without it — every record written before the set existed — is compared with
// nothing: its staleness is `not_checked`, never stale. A change to the set is a new marker.
//
// Pure: the settings are read by the caller.

import { deliveryPathExclusions, type GeneratedPathProvenance } from './worktree-path-policy.js';

/** The marker of a tree taken with `deliveryOnlyPaths` — the set as it is named now. */
export const DELIVERY_TREE_EXCLUSION = 'cr-docs-folder+checks-env+proven-exports@2';

export interface DeliveryOnlyPathsInput {
  readonly worktreePath: string;
  // The CR docs folder, absolute. Left out whole when it is inside the worktree.
  readonly crDocsDir: string;
  // The repository's settings (`settings.verification.envPath`); absent: the default placement.
  readonly settings?: Record<string, unknown>;
  readonly provenance?: GeneratedPathProvenance;
}

/**
 * The worktree-relative paths left out of a delivered tree: the CR docs folder (when it is inside
 * the worktree, not the worktree itself) and the checks env file's placement (when the settings
 * name a valid one). A folder leaves out everything under it.
 */
export function deliveryOnlyPaths(input: DeliveryOnlyPathsInput): string[] {
  return deliveryPathExclusions(input);
}
