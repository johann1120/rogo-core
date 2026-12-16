// The final review's fix, delivered (final-review-sends-fixes-to-developer 2.3, 2.4).
//
// A developer revise at change-request scope has no `phase_committer` after it: that step refuses
// to run outside a phase. So the activity itself commits the fix — `[CR-<n>] Final review fix
// (step <key>)`, the whole tree, as the phase commit does — and the executor pushes it with the
// step's own commit. Its record then carries the commit's `sha` and a fresh `functionalAreaCheck`,
// so the final review's next round judges the newest check, never the last phase's.
//
// A fix that says it needs the design changed (`needsDesignChange`) is none of that: its accepted
// delivery closes `blocked`, the final gate's `on_block: 'notify_human'` parks it for a person,
// and nothing of it is committed.

import type { AgentContext, AgentResult } from '../../../../agent-execution/core/domain/agent.js';
import { getLogger } from '../../../../logger.js';
import type { IGitService } from '../../../../shared/core/ports/GitService.port.js';
import { toldFinalFix } from '../../../core/activities/developer/final-fix.js';
import {
  finalFixDesignChangeReason,
  finalFixDesignCompletion,
} from '../../../core/activities/developer/final-fix-completion.js';
import {
  readDelivery,
  readDoerDelivery,
  recordCompletion,
} from '../../../core/doer-reviewer/delivery.js';
import { finalFixCommitMessage } from '../../../core/domain/code-commit-message.js';
import { completionRoutePark } from '../../../core/domain/completion-action-routing.js';
import { getChangeRequestService } from '../../../core/ports/ChangeRequestService.port.js';
import { computeFunctionalAreaCheck, readCrDiff } from '../system/functional-area-check.js';

// The output key a fix that needs the design changed carries its reason under (the developer's
// `toOutput` hoists it from the payload).
export { NEEDS_DESIGN_CHANGE_KEY } from '../../../core/activities/developer/final-fix-completion.js';

// What the record's output gains from the fix's commit.
export interface FinalFixStamp {
  committed: boolean;
  sha: string | null;
  branch: string;
  functionalAreaCheck?: unknown;
}

export interface FinalFixCommit {
  // Whether a commit landed (false: the tree held nothing to commit).
  committed: boolean;
  stamp: FinalFixStamp;
  // Why the delivery cannot stand, once the commit is pushed: the functional area check could not
  // be computed, and a fix is never passed blind. Null when it stands.
  refusal: string | null;
}

type RunContext = Omit<AgentContext, 'signal' | 'deadlineAt'>;

/** The reason an accepted delivery asks for a design change; null when it does not. */
export function designChangeAsked(result: AgentResult): string | null {
  const output = result.outputData;
  if (output?.shape !== 'structured') return null;
  const retained =
    result.status === 'blocked' && readDelivery(output).completion?.handoff !== undefined;
  if (result.status !== 'success' && !retained) return null;
  return finalFixDesignChangeReason(output);
}

/**
 * An accepted delivery that asks for a design change, as the step closes it: `blocked`, with the
 * reason named — the gate returns the block and parks the change request for a person. Any other
 * result unchanged.
 */
export function withDesignChangeBlocked(result: AgentResult, context?: RunContext): AgentResult {
  const reason = designChangeAsked(result);
  const output = result.outputData;
  if (reason === null || output?.shape !== 'structured') return result;
  const handoff = context === undefined ? null : finalFixDesignCompletion(context, output, reason);
  return {
    ...result,
    status: 'blocked',
    parkOutcome: completionRoutePark('final_fix_design_change'),
    ...(handoff === null
      ? {}
      : {
          outputData: recordCompletion(output, {
            assessments: [handoff.assessment],
            handoff,
            sourceAssessments: [{ source: 'plan', inputDigest: handoff.assessment.inputDigest }],
          }),
        }),
    errorMessage: `The final review's fix needs a design change, so a person decides: ${reason}`,
  };
}

/**
 * A final fix closed `blocked` on its design-change ask (`withDesignChangeBlocked`): none of its
 * code is applied. Once the step's own record files are committed, the worktree goes back to that
 * commit — tracked edits reverted, untracked files removed (ignored ones kept) — so the abandoned
 * edits never ride a later commit (the next fix's, or `cr_closer`'s). Any other result: nothing.
 */
export async function discardDesignChangeFix(
  context: RunContext,
  result: AgentResult,
  git: IGitService,
): Promise<boolean> {
  const output = result.outputData;
  if (result.status !== 'blocked' || output?.shape !== 'structured' || context.phase !== null) {
    return false;
  }
  const reason = finalFixDesignChangeReason(output);
  if (reason === null) return false;
  const head = await git.worktreeHead(context.repositoryId, context.changeRequestId);
  if (head === null) return false;
  await git.resetWorktree(context.repositoryId, context.changeRequestId, head, { clean: true });
  getLogger().info({ head }, 'executor.final_fix.design_change_discarded');
  return true;
}

/** Whether a delivery is the final review's accepted fix: no phase, told `finalFix`. */
export function isFinalFixDelivery(context: RunContext, result: AgentResult): boolean {
  const output = result.outputData;
  if (result.status !== 'success' || output?.shape !== 'structured') return false;
  if (context.phase !== null) return false;
  return toldFinalFix(toldParametersOf(output));
}

// A routing fact of the developer's delivery, read through the record's reader: its `forWorkflow`
// part, or the top-level key of a record written before it (plan-review-on-the-shared-doer-
// reviewer-base 2.6).
function toldParametersOf(output: object): unknown {
  return readDoerDelivery(output, { side: 'doer' }).forWorkflow.toldParameters;
}

/**
 * Commit the fix's whole tree on the feature branch and check it against the functional area
 * list. A git failure throws (the caller parks the step as it does any delivery failure); a check
 * that could not be computed comes back as the `refusal`, for the caller to raise once the commit
 * is pushed.
 */
export async function commitFinalFix(
  context: RunContext,
  git: IGitService,
): Promise<FinalFixCommit> {
  const cr = await getChangeRequestService().findById(context.changeRequestId);
  if (!cr) throw new Error(`final review fix: change request ${context.changeRequestId} not found`);
  const branch = context.changeRequestBranch;
  const message = finalFixCommitMessage(context.changeRequestNumber);
  const { committed, sha } = await git.commitAll(context.worktreePath, message, {
    expectedBranch: branch,
    repoId: context.repositoryId,
  });
  const diff = await readCrDiff(context, git, cr.targetBranch);
  const outcome = await computeFunctionalAreaCheck(
    context,
    git,
    { id: cr.id, targetBranch: cr.targetBranch },
    branch,
    diff,
  );
  getLogger().info(
    { committed, sha, branch, functionalAreaCheck: outcome.kind },
    'executor.final_fix.committed',
  );
  return {
    committed,
    stamp: {
      committed,
      sha,
      branch,
      ...(outcome.kind === 'checked' && { functionalAreaCheck: outcome.check }),
    },
    refusal:
      outcome.kind === 'failed'
        ? `final review fix: the functional area check could not be computed (${outcome.reason}); the fix is not passed blind`
        : null,
  };
}
