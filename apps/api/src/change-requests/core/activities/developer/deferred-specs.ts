// What the developer gate's deferred-spec rules read (developer-loop-speed-and-judge-convergence
// 5.4), read in `prepareGate` — and only when a submission defers specs, so a run that defers
// nothing does no extra I/O. (The central requirement-spec check reads a snapshot of the delivered
// tree instead, `withDeliveredTree` in `contract.ts`.)
//
//   - the repository's spec patterns, from its settings (`settings.verification.specPatterns`);
//   - the delivered diff: the work tree against the change request's recorded base, including
//     earlier committed phases and the current uncommitted work. Never HEAD: a final fix
//     carries deferred specs from phases the committer already committed.
//
// What cannot be read is left unread — the defaults for the patterns, `null` for the diff (the
// rule then holds the entry to the report's own `fileChanges`) — never a denial on its own.

import { getLogger } from '../../../../logger.js';
import { getGitService } from '../../../../shared/core/ports/GitService.port.js';
import { getChangeRequestService } from '../../ports/ChangeRequestService.port.js';
import { changeBaseOf } from '../../scope/change-tree-facts.js';
import { repositorySpecPatterns } from '../repository-spec-patterns.js';

import type { DeveloperGateContext } from './gate.js';
import type { SubmitFileChangesInput } from './schema.js';

/** The gate context with what judging this payload's `deferredSpecs` needs. */
export async function withDeferredSpecFacts(
  payload: SubmitFileChangesInput,
  ctx: DeveloperGateContext,
): Promise<DeveloperGateContext> {
  if ((payload.deferredSpecs ?? []).length === 0) return ctx;
  const [specPatterns, deliveredPaths] = await Promise.all([
    specPatternsOf(ctx.changeRequestId),
    deliveredPathsOf(ctx),
  ]);
  return {
    ...ctx,
    ...(specPatterns !== null && { specPatterns }),
    deliveredPaths,
  };
}

function specPatternsOf(changeRequestId: string | undefined): Promise<readonly string[] | null> {
  return repositorySpecPatterns(
    changeRequestId,
    'developer gate: the repository settings could not be read — deferredSpecs are held to the default spec patterns',
  );
}

async function deliveredPathsOf(ctx: DeveloperGateContext): Promise<Set<string> | null> {
  const { worktreePath, changeRequestId } = ctx;
  if (worktreePath === undefined) return null;
  try {
    if (changeRequestId === undefined) return null;
    const cr = await getChangeRequestService().findById(changeRequestId);
    if (cr === null) throw new Error(`change request ${changeRequestId} not found`);
    const git = getGitService();
    // A recorded base includes earlier committed phases. On pre-base records use git ancestry;
    // an unread base stays unread, never silently becomes HEAD and loses carried specs.
    const base = await changeBaseOf(cr, git);
    const now = await git.snapshotWorkingTree(worktreePath);
    const changes = await git.diffTrees(worktreePath, base, now);
    return new Set(changes.filter((c) => c.status !== 'deleted').map((c) => c.path));
  } catch (error) {
    getLogger().warn(
      { worktreePath, err: error },
      'developer gate: the delivered diff could not be read — deferredSpecs are held to the report',
    );
    return null;
  }
}
