// At a phase boundary the branch takes in whatever landed on the target: a fast-forward when it is
// behind, else a merge commit (`bringToTarget`, the one way a branch is moved), so every phase
// builds on the code as it is now. What the branch or the target changed is never classified:
// only a merge that really conflicts stops it, stored in BaseConflicts with the branch's code kept
// (the git port's merge aborts on a conflict).
import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import type { IRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import type { IFrozenSettings } from '../../../platform/core/ports/FrozenSettings.port.js';
import { ChangeRequestNotFoundError } from '../../../shared/core/domain/errors.js';
import { withTimeout } from '../../../shared/core/domain/timeout.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import { baseConflictReason, COMMITS_LISTED } from '../domain/base-conflict.js';
import { gitLimitsOf } from '../domain/git-limits.js';
import type { IBaseConflicts } from '../ports/BaseConflicts.port.js';
import type { IChangeRequestService } from '../ports/ChangeRequestService.port.js';
import type { ICrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import type { ICrStore } from '../ports/CrStore.port.js';
import { uncheckedReason } from './base-conflict/check.js';
import { itemsOf } from './base-conflict/hunks.js';
import { recordBranchHead } from './branch-head.js';
import { bringToTarget } from './take-target.js';

export interface EarlyUpdateInput {
  changeRequestId: string;
  phaseId: string;
}

export type EarlyUpdateResult =
  | { kind: 'current'; targetSha: string | null }
  | { kind: 'updated'; targetSha: string; headSha: string }
  | {
      kind: 'blocked';
      reason: string;
      baseCheckFailure: 'conflict' | 'unchecked';
      baseConflictId: string | null;
    };

export interface EarlyUpdateDeps {
  git: Pick<
    IGitService,
    | 'ensureBareClone'
    | 'headSha'
    | 'worktreeHead'
    | 'mergeBase'
    | 'logRange'
    | 'mergeConflicts'
    | 'mergeIntoWorktree'
    | 'fastForwardWorktree'
    | 'pushBranch'
  >;
  changeRequests: Pick<IChangeRequestService, 'findById' | 'recordBaseSha'>;
  repositories: Pick<IRepositoryService, 'findById'>;
  baseConflicts: Pick<IBaseConflicts, 'open' | 'supersedeOpen'>;
  frozenSettings: Pick<IFrozenSettings, 'read'>;
  crChanges: Pick<ICrChangeNotifier, 'bump'>;
  crStore: ICrStore;
}

const FETCH_MS = 30_000;

function unchecked(target: string, reason: string): EarlyUpdateResult {
  return {
    kind: 'blocked',
    reason: uncheckedReason(target, reason),
    baseCheckFailure: 'unchecked',
    baseConflictId: null,
  };
}

interface ConflictContext {
  input: EarlyUpdateInput;
  deps: EarlyUpdateDeps;
  cr: { id: string; targetBranch: string };
  repositoryId: string;
  targetSha: string;
}

// Opens the base conflict a merge of the target into `ours` would hit, or null when it is clean.
async function openConflict(
  { input, deps, cr, repositoryId, targetSha }: ConflictContext,
  ours: string,
): Promise<EarlyUpdateResult | null> {
  const read = await deps.git.mergeConflicts(repositoryId, ours, targetSha);
  if (read.clean) return null;
  const files = read.files.map((file) => file.path);
  const commits = await deps.git.logRange(repositoryId, ours, targetSha, COMMITS_LISTED);
  const opened = await deps.baseConflicts.open(
    {
      changeRequestId: cr.id,
      source: 'check',
      redoRequestId: null,
      activityType: 'phase_boundary_update',
      targetBranch: cr.targetBranch,
      targetSha,
      oursSha: ours,
      commits: commits.commits,
      commitsTotal: commits.count,
      files,
    },
    itemsOf(read.files, { ours, theirs: targetSha }),
    null,
  );
  await deps.crChanges.bump(cr.id, 'base_conflict.found', input.phaseId);
  return {
    kind: 'blocked',
    reason: baseConflictReason(cr.targetBranch, files),
    baseCheckFailure: 'conflict',
    baseConflictId: opened.id,
  };
}

// The merge refused: the conflict at the worktree's head when one can be read, else unchecked.
async function refusedMerge(
  context: ConflictContext,
  conflicts: readonly string[],
): Promise<EarlyUpdateResult> {
  const current = await context.deps.git.worktreeHead(context.repositoryId, context.cr.id);
  const found = current === null ? null : await openConflict(context, current);
  return (
    found ??
    unchecked(context.cr.targetBranch, `the update could not merge ${conflicts.join(', ')}`)
  );
}

// Brings the branch to the target (`bringToTarget`): a fast-forward, or a merge commit. A merge
// git refuses is read back as the conflict it hit.
async function takeWhole(
  context: ConflictContext & { cr: { crNumber: number } },
  head: string,
  finish: (headSha: string) => Promise<EarlyUpdateResult>,
): Promise<EarlyUpdateResult> {
  const { input, deps, cr, repositoryId, targetSha } = context;
  const brought = await bringToTarget(deps.git, {
    repositoryId,
    crId: cr.id,
    head,
    targetSha,
    message: `rogo: update CR-${String(cr.crNumber)} from ${cr.targetBranch} before phase ${input.phaseId}`,
  });
  if (!brought.moved) return await refusedMerge(context, brought.conflicts);
  return await finish(brought.headSha);
}

export async function earlyUpdate(
  input: EarlyUpdateInput,
  deps: EarlyUpdateDeps,
): Promise<EarlyUpdateResult> {
  const cr = await deps.changeRequests.findById(input.changeRequestId);
  if (cr === null) throw new ChangeRequestNotFoundError(input.changeRequestId);
  const branch = cr.featureBranchName;
  if (branch === null) return { kind: 'current', targetSha: null };
  const repo = await deps.repositories.findById(cr.repositoryId);
  if (repo === null) return unchecked(cr.targetBranch, 'the repository is missing');
  try {
    await withTimeout(deps.git.ensureBareClone(repo.id, repo.repoUrl), FETCH_MS);
    const targetSha = await deps.git.headSha(repo.id, `origin/${cr.targetBranch}`);
    if (targetSha === null) return unchecked(cr.targetBranch, `origin has no ${cr.targetBranch}`);
    const head = await deps.git.worktreeHead(repo.id, cr.id);
    if (head === null) return { kind: 'current', targetSha };
    const ahead = await deps.git.logRange(repo.id, head, targetSha, COMMITS_LISTED);
    const finish = async (headSha: string): Promise<EarlyUpdateResult> => {
      // Publish the committed local head even if its push drops, so overlap never reads the
      // earlier phase head against a branch that already merged the target. The row's base
      // receipt follows the push; a retry resends it without writing a second merge.
      await recordBranchHead(cr.id, { headSha, baseSha: targetSha }, deps.crStore);
      const limits = gitLimitsOf(await deps.frozenSettings.read(cr.id));
      await deps.git.pushBranch(repo.id, repo.repoUrl, branch, { retry: limits.push });
      await deps.changeRequests.recordBaseSha(cr.id, targetSha);
      await deps.baseConflicts.supersedeOpen(cr.id);
      await deps.crChanges.bump(cr.id, 'cr.details', input.phaseId);
      getLogger().info(
        { changeRequestId: cr.id, phaseId: input.phaseId, targetSha, headSha },
        'cr.base_updated',
      );
      return { kind: 'updated', targetSha, headSha };
    };
    if (ahead.count === 0)
      return cr.baseSha === targetSha ? { kind: 'current', targetSha } : await finish(head);
    const context = { input, deps, cr, repositoryId: repo.id, targetSha };
    const blocked = await openConflict(context, head);
    if (blocked !== null) return blocked;
    return await takeWhole(context, head, finish);
  } catch (error) {
    getLogger().warn(
      { err: error, changeRequestId: cr.id, phaseId: input.phaseId },
      'cr.early_update.failed',
    );
    return unchecked(cr.targetBranch, errorMessage(error));
  }
}
