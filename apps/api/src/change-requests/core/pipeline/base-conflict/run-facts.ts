// What a merge resolution's run tells its run tools (model-step-tools 9.1): a feature's run, owned
// by the merge conflict, with no activity record — so its owner, the proposer, hands the engine
// these facts (`FeatureRunContext.stepFacts`). Built from the owners every other reader uses: the
// conflict reads (`conflict-reads.ts`), the composer and the check (`resolution.ts`), the change
// request's git reads, scopes and changes (`crWorkReadsOf`), and its checks over a ledger keyed by
// the run (`crRunChecksOf`).

import type { ChangeRequest } from '../../../../shared/core/domain/types.js';
import type { RunGitReads, RunScope, ScopeRange } from '../../../../shared/core/ports/run-git.js';
import type { BaseConflictWithItems } from '../../domain/base-conflict.js';
import type { VerificationLimits } from '../../domain/verification-limits.js';
import type { CrChanges } from '../../scope/cr-changes.js';
import { crRunChecksOf, crWorkReadsOf } from '../../scope/run-reads.js';
import type { RunCheckFacts } from '../../verification/check-runs.js';
import { runCheckLedger } from '../../verification/check-runs.js';
import { conflictOf, conflictsListed } from './conflict-reads.js';
import { checkResolution, composeResolution, type ResolutionCheckDeps } from './resolution.js';
import type { MergeResolutionRunFacts } from './run-facts-port.js';

export type { MergeResolutionRunFacts } from './run-facts-port.js';

// The facts a merge resolution's run hands its tools — the names and shapes `CrRunFacts` gives them.
export interface MergeRunFacts {
  readonly mergeResolution: MergeResolutionRunFacts;
  readonly git: RunGitReads;
  readonly resolveScope: (scope: RunScope) => Promise<ScopeRange>;
  readonly changes: (scope: RunScope) => Promise<CrChanges>;
  readonly checks: RunCheckFacts;
}

export interface MergeRunFactsInput {
  readonly merge: BaseConflictWithItems;
  readonly cr: ChangeRequest;
  // The run's id: its checks' ledger (`runCheckLedger`), opened and closed by the proposer.
  readonly runId: string;
  readonly worktreePath: string;
  readonly verificationLimits?: VerificationLimits;
}

export function mergeRunFactsOf(
  input: MergeRunFactsInput,
  deps: Omit<ResolutionCheckDeps, 'ledger' | 'sources'>,
): MergeRunFacts {
  const { merge, cr } = input;
  const crOf = () => Promise.resolve(cr);
  // `target_since_base` reads up to the target sha the merge conflict was found at.
  const work = crWorkReadsOf(crOf, () => Promise.resolve(merge.targetSha));
  const { checks, sources } = crRunChecksOf({
    changeRequestId: cr.id,
    runId: input.runId,
    worktreePath: input.worktreePath,
    ...(input.verificationLimits !== undefined && { verificationLimits: input.verificationLimits }),
  });
  const target = { merge, repositoryId: cr.repositoryId };
  return {
    ...work,
    checks,
    mergeResolution: {
      conflicts: () => conflictsListed(merge),
      conflict: (id) => conflictOf(merge, id),
      preview: (resolutions) => composeResolution({ ...target, resolutions, git: deps.git }),
      check: (resolutions, waitMs) =>
        checkResolution(
          { ...target, changeRequestId: cr.id, resolutions, waitMs },
          { ...deps, ledger: runCheckLedger(input.runId), sources },
        ),
    },
  };
}
