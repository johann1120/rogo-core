// Restart a change request stranded on an older workflow version: one started before a breaking
// workflow change, so no worker runs its queue and it has no state record — pause, cancel,
// resume and redo all refuse it. It goes back to a draft with its intake intact, and starts again
// from the beginning on the workflow that runs here.
//
// In order, each step safe to repeat after a failure of the next:
//   1. its old run terminated (`cr-<id>`; already closed is fine);
//   2. its branch started over on its target branch as origin has it now, as a restart from the
//      first step does (_plans/conversation-windows-and-detail-level.md 6.3): reset to
//      `origin/<target>`'s head and cleaned, the base recorded, nothing pushed — the head origin
//      has is kept as the branch's push lease, and the new run's first push is forced over it;
//   3. every earlier run closed and kept (_plans/activity-data-model.md Phase 6,
//      `closeEarlierRuns`): what is live closed, nothing deleted; no document is carried, so every
//      earlier path leaves the documents index, and the start writes the intake's documents again;
//   4. its current run ended (`stranded_reset`, _plans/activity-data-model.md 3.1) — before the row
//      is a draft again, so no start can find the old run still open; a repeat finds none open;
//   5. its row back to a draft nobody claimed (`resetStrandedToDraft`).
// The caller then starts it as any draft is started: its branch is already cut, so the start
// keeps it and commits the brief and the intake documents on it (`startChangeRequest`), and opens
// the next run. Nothing here starts a workflow or opens a run.

import { getLogger } from '../../../logger.js';
import { getRepositoryService } from '../../../organization/core/ports/RepositoryService.port.js';
import { withRunContext } from '../../../run-context.js';
import type { ChangeRequest } from '../../../shared/core/domain/types.js';
import { getGitService, pushLeaseRef } from '../../../shared/core/ports/GitService.port.js';
import {
  getWorkflowEngine,
  WorkflowRunClosedError,
} from '../../../shared/core/ports/WorkflowEngine.port.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { getActivityRecordRepository } from '../ports/ActivityRecordRepository.port.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { getRecordPlacement } from '../ports/RecordPlacement.port.js';
import { intakeRecordOf } from './intake-result-writer.js';
import { closeEarlierRuns } from './redo/close-earlier-runs.js';

// The global error middleware reads these fields: 409, with why and the way on.
export class RestartStrandedRefusedError extends Error {
  readonly statusCode = 409;
  readonly code = 'RESTART_REFUSED';
  readonly retriable = false;

  constructor(
    readonly crId: string,
    reason: string,
    readonly remediation: string,
  ) {
    super(`Change request ${crId} cannot be restarted: ${reason}`);
    this.name = 'RestartStrandedRefusedError';
  }
}

// What restarting needs, or the refusal that says what is missing.
interface Restartable {
  cr: ChangeRequest;
  branch: string;
  repoUrl: string;
  // The worktree's head before the reset, for the line that says what it moved from.
  headBefore: string;
}

async function restartable(id: string): Promise<Restartable> {
  const refuse = (reason: string, remediation: string): never => {
    throw new RestartStrandedRefusedError(id, reason, remediation);
  };
  const cr = await getChangeRequestService().findById(id);
  if (cr === null) return refuse('it does not exist', 'none');
  if ((await getCrStateReader().read(id)) !== null) {
    refuse('it runs on the current workflow version', 'redo it from its first step instead');
  }
  if ((cr.startedBy ?? null) === null) refuse('it was never started', 'start it');
  if ((await intakeRecordOf(getActivityRecordRepository(), id)) === null) {
    refuse('it has no intake result to start again from', 'delete it and run intake again');
  }
  const branch = cr.featureBranchName;
  if (branch === null || (cr.requirements ?? null) === null) {
    return refuse(
      'it has no recorded branch or brief to start again from',
      'delete it and run intake again',
    );
  }
  const repo = await getRepositoryService().findById(cr.repositoryId);
  if (repo === null) return refuse('its repository is gone', 'delete it');
  const headBefore = await getGitService().worktreeHead(cr.repositoryId, id);
  if (headBefore === null) {
    return refuse('its worktree is missing', 'delete it and run intake again');
  }
  return { cr, branch, repoUrl: repo.repoUrl, headBefore };
}

// Whether it can be restarted, without doing anything: throws the refusal a restart would.
export async function checkRestartable(id: string): Promise<void> {
  await restartable(id);
}

// Its branch started over on its target branch's head, as origin has it now, and cleaned; the
// base recorded. Nothing is pushed: pushed now, the open pull request would get a head already in
// its base, which GitHub can mark merged. The head origin has is kept as the branch's push lease
// instead (`pushLeaseRef`), and the new run's first push is forced over it.
async function resetBranch({ cr, branch, repoUrl, headBefore }: Restartable): Promise<void> {
  const git = getGitService();
  const log = getLogger();
  await git.ensureBareClone(cr.repositoryId, repoUrl);
  const base = await git.headSha(cr.repositoryId, `origin/${cr.targetBranch}`);
  if (base === null) {
    throw new RestartStrandedRefusedError(
      cr.id,
      `origin has no ${cr.targetBranch} to start again on`,
      'none',
    );
  }
  const onOrigin = await git.headSha(cr.repositoryId, `origin/${branch}`);
  if (onOrigin !== null) {
    const lease = await git.keepRef(cr.repositoryId, pushLeaseRef(branch), onOrigin);
    log.info({ branch, lease }, 'cr.restart_stranded.push_deferred');
  }
  await git.resetWorktree(cr.repositoryId, cr.id, base, { clean: true });
  log.info({ branch, before: headBefore, after: base }, 'cr.restart_stranded.branch_reset');
  await getChangeRequestService().recordBaseSha(cr.id, base);
}

// In the change request's frame (run-logging 0.3).
export function resetStrandedChangeRequest(id: string, by: string): Promise<void> {
  return withRunContext({ changeRequestId: id }, () => resetStranded(id, by));
}

async function resetStranded(id: string, by: string): Promise<void> {
  const target = await restartable(id);
  // The restart's moment: what an earlier run made came before it.
  const before = new Date();
  const workflowId = workflowIdFor(id);
  try {
    await getWorkflowEngine().terminate(
      workflowId,
      `restarted on the current workflow version by ${by}`,
    );
    getLogger().info({ workflowId, by }, 'cr.restart_stranded.terminated');
  } catch (error) {
    if (!(error instanceof WorkflowRunClosedError)) throw error;
  }
  await resetBranch(target);
  await closeEarlierRuns(target.cr, before, { keepIntakeDocuments: false });
  const ended = await getRecordPlacement().endRun({
    changeRequestId: id,
    reason: 'stranded_reset',
  });
  if (ended !== null) getLogger().info({ run: ended.number }, 'cr.restart_stranded.run_ended');
  if (!(await getChangeRequestService().resetStrandedToDraft(id))) {
    throw new RestartStrandedRefusedError(
      id,
      'it changed while it was being restarted',
      'read it again',
    );
  }
  getLogger().info({ by }, 'cr.restart_stranded.reset');
  await getCrChangeNotifier().bump(id, 'cr.status');
}
