// What the leftover reaper (core/cleanup/leftover-reaper.ts) reads about this
// stack's change requests (box-disk-maintenance 5.8): the rows by id and by
// status, each with the moment it failed or was cancelled, and whether its workflow is still
// running. Read-only; the database is this stack's own, so a CR id found on a
// Docker label that is not here belongs to another stack or to nobody, and is
// never touched.
//
// The concrete adapter is `infrastructure/data/prisma/PrismaCrCleanupReader.ts`
// (Prisma, plus a Temporal describe handed in by wiring); the fake is
// `__fakes__/FakeCrCleanupReader.ts`.

import type { CrStatus } from '@rogo/api-schemas';

export interface CleanupCr {
  readonly id: string;
  readonly repositoryId: string;
  // The repository's name: the preview slot (`derivePreviewSlot`) and the
  // repo's `stop` command are given it.
  readonly repoName: string;
  readonly crNumber: number;
  readonly slug: string;
  readonly status: CrStatus;
  // As recorded on the row when its branch was cut; null before that.
  readonly worktreePath: string | null;
  readonly featureBranchName: string | null;
  // The current failed terminal checkpoint's lifecycle.at. Null while the
  // canonical state is not failed; legacy events never authorize cleanup.
  readonly failedAt: Date | null;
  // The current cancelled terminal checkpoint's lifecycle.at, read the same way.
  // Null while the canonical state is not cancelled. A cancelled CR keeps its
  // worktree for the failed grace (_plans/one-redo-always-available.md, 1.5).
  readonly cancelledAt: Date | null;
}

// Temporal's word on a CR's workflow:
//   open    — running;
//   closed  — completed, failed, cancelled, terminated or timed out, or not
//             found at all (never started, or past Temporal's retention);
//   unknown — Temporal did not answer in time, or answered something else.
export type CrWorkflowState = 'open' | 'closed' | 'unknown';

export interface CrCleanupReader {
  // The rows among `ids` that exist; an id that is not a CR of this database
  // (or not a uuid at all) is simply absent from the answer.
  byIds(ids: readonly string[]): Promise<CleanupCr[]>;
  // Every canonically selected CR in `statuses` that has a worktree recorded.
  // A row without a valid canonical checkpoint cannot authorize cleanup.
  withWorktreeByStatus(statuses: readonly CrStatus[]): Promise<CleanupCr[]>;
  // Never throws: a failure to ask is `unknown`.
  workflowState(crId: string): Promise<CrWorkflowState>;
}

let _impl: CrCleanupReader | undefined;

export function registerCrCleanupReader(impl: CrCleanupReader): void {
  _impl = impl;
}

export function getCrCleanupReader(): CrCleanupReader {
  if (!_impl) {
    throw new Error('CrCleanupReader not wired. Call wireLeftoverReaper() first.');
  }
  return _impl;
}

export function resetCrCleanupReader(): void {
  _impl = undefined;
}
