// The repository, and the worktrees a change works in — `domain-kernel`.

import type { AssuranceLevel } from '../../../../change-requests/core/domain/assurance-level.js';

export interface Repository {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  repoUrl: string;
  defaultBranch: string;
  clonePath: string | null;
  settings: Record<string, unknown>;
  // The operator's assurance-level pin for every CR in this repo. Optional so
  // literal constructors in tests stay valid; absent or null means nothing is
  // pinned here and the walk falls through to the derived rule.
  assuranceLevelPin?: AssuranceLevel | null;
  // Whether `cr_closer` may ever land a feature branch directly on the target
  // branch. False makes a direct merge structurally unreachable regardless of
  // any CR's `autoMerge` — the only outcome is a PR (github.com repos) or,
  // failing that, a pushed feature branch that goes no further. Optional so
  // literal constructors in tests stay valid; absent means true (today's
  // behaviour, unchanged for every existing repo).
  allowDirectMerge?: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// Returned by IGitService.createWorktree. `path` is absolute on disk.
export interface WorktreeInfo {
  path: string;
  branch: string;
  baseBranch: string;
}

// What happened when a dev worktree was brought back up to the CR branch tip
// (vscode-producer-steps Phase 3). A dev worktree is created once and reused
// for the whole CR, so on round 2 of a gate cycle — and on the second
// structured step of any CR — the new brief and the reviewer's findings are
// on the CR branch and NOT in the tree the developer has open. Nothing said
// so; they designed against last cycle's brief.
//
// `dirty` and `diverged` are reported, never fixed: an uncommitted change is
// the developer's own work and a fast-forward would either fail or discard
// it. The caller tells them; git never touches it.
export type DevWorktreeRefresh =
  | { state: 'up-to-date' }
  | { state: 'fast-forwarded'; sha: string }
  | { state: 'dirty' }
  | { state: 'diverged'; ahead: number; behind: number }
  // No worktree to refresh, or no CR branch to refresh it from.
  | { state: 'absent' }
  | { state: 'no-base' }
  // Not a dev worktree at all — a code review opens the CR worktree itself,
  // because its subject is the developer's UNCOMMITTED edits and no checkout
  // of a commit contains them. Nothing to fast-forward (it is the CR branch),
  // and its dirtiness is the deliverable, not a problem to report.
  | { state: 'cr-worktree' };
