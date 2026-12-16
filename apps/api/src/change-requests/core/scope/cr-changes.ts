// What a change request changed, for a scope (model-step-tools 4.1, 4.2): the one owner of "what
// changed, against which base, leaving what out", which the `/changes` route's running phase, the
// agent interface's `cr_changes`, the gate history's Now block and each model's own `git diff`
// each decided before.
//
//   - A scope resolves to refs here: `cr` from the change's base (`changeBaseOf`) to the working
//     tree; `phase` from the running phase's start (the branch head while the phase runs) to the
//     working tree; `since_review` from the tree the last review judged (the revise base's
//     delivered tree) to the working tree; `target_since_base` from the base to the target
//     branch's tip — what landed there since the change began.
//   - Git is asked through `RunGitReads`; untracked files are included (`to === null`).
//   - Every path is classed by `isReviewableChange` and the change's export provenance: Rogo's
//     generated records — a CR document, an exact decision export — are listed apart, never as the
//     change's; authored governance (`_rogo/policy.yaml`, a standard, the central list) is the
//     change's. `pipeline` keeps the route's flag (`isPipelineRecord`) beside it.

import type { ChangedFile, IGitService } from '../../../shared/core/ports/GitService.port.js';
import type { RunGitReads, RunScope, ScopeRange } from '../../../shared/core/ports/run-git.js';
import { isPipelineRecord } from '../domain/pipelineRecords.js';
import {
  type GeneratedPathProvenance,
  isReviewableChange,
} from '../domain/worktree-path-policy.js';

export interface ScopeFacts {
  // The change's base (`changeBaseOf`).
  base(): Promise<string>;
  // The running phase's start: the branch head while the phase runs; null when no phase runs.
  phaseStart(): Promise<string | null>;
  // The tree the last review judged; null when nothing was reviewed in this run's gate yet.
  reviewedTree(): Promise<string | null>;
  // The target branch's tip as the clone last mirrored it; null when it cannot be read.
  targetTip(): Promise<string | null>;
}

export class ScopeUnavailableError extends Error {
  override readonly name = 'ScopeUnavailableError';
}

/** The refs a scope names, or `ScopeUnavailableError` saying why it has none. */
export async function scopeRangeOf(scope: RunScope, facts: ScopeFacts): Promise<ScopeRange> {
  switch (scope) {
    case 'cr': {
      return { from: await facts.base(), to: null };
    }
    case 'phase': {
      const start = await facts.phaseStart();
      if (start === null) throw new ScopeUnavailableError('No phase is running: use scope `cr`.');
      return { from: start, to: null };
    }
    case 'since_review': {
      const tree = await facts.reviewedTree();
      if (tree === null)
        throw new ScopeUnavailableError(
          'Nothing was reviewed in this gate yet, so there is no reviewed tree: use scope `cr`.',
        );
      return { from: tree, to: null };
    }
    case 'target_since_base': {
      const tip = await facts.targetTip();
      if (tip === null) throw new ScopeUnavailableError("The target branch's tip cannot be read.");
      return { from: await facts.base(), to: tip };
    }
  }
}

export interface ClassedChange extends ChangedFile {
  // The route's flag: one of Rogo's pipeline records (`isPipelineRecord`).
  readonly pipeline: boolean;
}

export interface CrChanges extends ScopeRange {
  readonly scope: RunScope;
  // The change's own files, authored governance included.
  readonly files: readonly ClassedChange[];
  // Rogo's generated records — CR documents, exact decision exports — listed apart.
  readonly records: readonly ClassedChange[];
}

/** Rows of a range, classed: the change's own, and Rogo's records apart. */
export function classifyChanges(
  rows: readonly ChangedFile[],
  provenance: GeneratedPathProvenance,
): { files: ClassedChange[]; records: ClassedChange[] } {
  const files: ClassedChange[] = [];
  const records: ClassedChange[] = [];
  for (const row of rows) {
    const classed = { ...row, pipeline: isPipelineRecord(row.path, provenance) };
    (isReviewableChange(row.path, provenance) ? files : records).push(classed);
  }
  return { files, records };
}

/** What the change request changed in `scope`. */
export async function crChangesOf(
  scope: RunScope,
  deps: {
    git: Pick<RunGitReads, 'changedFiles'>;
    scopes: ScopeFacts;
    provenance: GeneratedPathProvenance;
  },
): Promise<CrChanges> {
  const range = await scopeRangeOf(scope, deps.scopes);
  const rows = await deps.git.changedFiles(range.from, range.to);
  return { scope, ...range, ...classifyChanges(rows, deps.provenance) };
}

/**
 * The running phase's start (4.2): the branch head while the phase's worktree exists, the tree the
 * phase's uncommitted work is measured from; null when there is no branch or no worktree. The
 * `/changes` route's running phase and the `phase` scope read it.
 */
export async function runningPhaseStart(
  cr: { id: string; repositoryId: string; featureBranchName: string | null },
  git: Pick<IGitService, 'worktreeExists' | 'headSha'>,
): Promise<string | null> {
  if (cr.featureBranchName === null) return null;
  if (!(await git.worktreeExists(cr.repositoryId, cr.id))) return null;
  return await git.headSha(cr.repositoryId, cr.featureBranchName);
}
