// A code commit that did not reach origin (_plans/push-failure-and-redo-recovery.md, Phase 3).
//
// A step's receipt is its store delivery (_plans/cr-lands-as-one-commit.md 1.1), and a push only
// brings origin up to date with the code commits made on the branch. So a push that dropped its connection after its own retries keeps the step done: the
// branch is marked push-pending (`pushPendingRef`, the head that was not pushed) and the next step
// pushes it before it starts. Every push of the branch sends its whole head, so whichever push
// lands next brings origin up to date and drops the mark (`pushBranch`). CR-15 (prod, 2026-11-04)
// parked a finished review round on one connect timeout, and the only way on was a redo that threw
// the round away.
//
// A rejection — someone else's commit on origin, a refused credential — is not deferred: the next
// push would get the same answer, so the step parks as before.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import {
  type GitPushRetryPolicy,
  type IGitService,
  pushPendingRef,
} from '../../../shared/core/ports/GitService.port.js';
import { isTransientPushError } from '../domain/transient-push-error.js';

interface PushTarget {
  repositoryId: string;
  repoUrl: string;
  branch: string;
  retry?: GitPushRetryPolicy;
}

// Runs `push`; a dropped connection after its retries marks the branch push-pending and answers
// `deferred` with the head that waits (`head`, read only then), anything else is thrown as it
// came.
export async function pushOrDefer(
  git: Pick<IGitService, 'keepRef'>,
  at: Omit<PushTarget, 'repoUrl' | 'retry'> & { head: () => Promise<string | null> },
  push: () => Promise<void>,
): Promise<{ deferred: false } | { deferred: true; head: string }> {
  try {
    await push();
    return { deferred: false };
  } catch (error) {
    if (!isTransientPushError(errorMessage(error))) throw error;
    const local = await at.head();
    if (local === null) throw error;
    const head = await git.keepRef(at.repositoryId, pushPendingRef(at.branch), local);
    getLogger().warn({ err: error, branch: at.branch, head }, 'git.push.deferred');
    return { deferred: true, head };
  }
}

// Before a step starts: a head an earlier step could not push is pushed now. A push that still
// fails is said and left marked — the step's own push, or the next one, carries it — so a
// passing network problem never fails a step that has not run yet.
export async function pushPendingHead(
  git: Pick<IGitService, 'headSha' | 'pushBranch'>,
  at: PushTarget,
): Promise<'none' | 'pushed' | 'pending'> {
  const pending = await git.headSha(at.repositoryId, pushPendingRef(at.branch));
  if (pending === null) return 'none';
  try {
    await git.pushBranch(at.repositoryId, at.repoUrl, at.branch, {
      ...(at.retry !== undefined && { retry: at.retry }),
    });
    getLogger().info({ branch: at.branch, pending }, 'git.push.pending_pushed');
    return 'pushed';
  } catch (error) {
    getLogger().warn({ err: error, branch: at.branch, pending }, 'git.push.still_pending');
    return 'pending';
  }
}
