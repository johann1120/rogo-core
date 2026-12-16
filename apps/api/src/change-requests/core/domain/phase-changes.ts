// What a phase changed, captured at the moment its commit lands and kept in
// the store (activity-cards-rework Phase 3). The worktree is deleted when a
// CR closes and the bare clone does not keep the CR branch, so every diff,
// file and count a closed CR's cards show comes from THIS row — the worktree
// is read only for the phase that is running.

import type { ChangedFile } from '../../../shared/core/ports/GitService.port.js';

export interface PhaseChangedFile extends ChangedFile {
  // `_rogo/` / `_adf/` bookkeeping (`isPipelineRecord`) — counted and folded
  // by every reader, never mixed into a code file list.
  readonly pipeline: boolean;
}

export interface PhaseChanges {
  readonly phaseId: string;
  // The commit's first parent — the exact range `parentSha..sha` is what the
  // phase changed. No previous-phase heuristic, no merge-base.
  readonly parentSha: string;
  readonly sha: string;
  readonly files: readonly PhaseChangedFile[];
  // The unified diff of the CODE files only, concatenated, capped at
  // `PHASE_DIFF_BYTE_CAP` — `truncated` says the cap bit.
  readonly diff: string;
  readonly truncated: boolean;
  readonly createdAt: Date;
}

export const PHASE_DIFF_BYTE_CAP = 1_000_000;
