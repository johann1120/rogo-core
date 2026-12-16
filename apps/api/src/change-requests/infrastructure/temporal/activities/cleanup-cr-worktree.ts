// Best-effort worktree removal when a CR completes (after the cr_closer's own
// deliverable has been committed — git-derived done-ness). Resolves the repo
// from the CR row, takes its preview down (the repo's `stop` in
// `_rogo/deploy.yaml`, run while the worktree still exists), then removes the
// worktree + feature branch. Failed CRs keep their worktree for inspection
// (P8-D7), and their preview with it; so do cancelled CRs on a workflow history
// that took the `cancel-keeps-worktree` marker (_plans/one-redo-always-available.md,
// 1.5), so either can be redone. A history from before that marker still calls
// this on cancel (P10-D4). The leftover reaper removes a kept worktree once the
// failed grace (`CR_REAPER_FAILED_GRACE_DAYS`) has passed. Errors are the caller's
// to swallow — except the preview's, which never stand in the way of the
// removal. Its preview lease goes back only when `stop` succeeded
// (_plans/rogo-preview-cap-and-build.md, 3.1); otherwise the leftover reaper
// releases it once nothing labelled for the CR is left.
//
// Repeat property: idempotent — a second call succeeds and changes nothing.
// A missing CR is a logged no-op; `IGitService.removeWorktree` is a no-op on
// a worktree or branch that is already gone (SimpleGitService swallows
// git's not-found on both, the fake deletes a map key); the dev-worktree
// reap only ever removes what it re-lists, so a reaped one is not seen again.

import { getLogger } from '../../../../logger.js';
import type { ChangeRequest } from '../../../../shared/core/domain/types/change-request.js';
import { holdsNoLocalWork } from '../../../../shared/core/domain/worktree-local-work.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type ReleasePreviewLeaseDeps,
  releasePreviewLease,
} from '../../../core/preview-leases/release.js';
import { runPreviewStop } from '../../../core/preview-leases/stop-preview.js';

import { withActivity } from './_correlation.js';

type PreviewPorts = Pick<WorkerPorts, 'repositories' | 'previewDeployer' | 'previewLeases'>;

// What the cleanup's `stop` came to (_plans/rogo-preview-cap-and-build.md, 3.1):
//   stopped — the repo's `stop` ran and exited 0: the preview is gone;
//   no_stop — nothing to run (no worktree, no or an invalid `deploy.yaml`, no `stop`);
//   failed  — `stop` exited non-zero, threw, or could not be run (no repository).
// Only `stopped` gives the lease back; the others leave it for the leftover reaper,
// which releases it once no object labelled for the CR is left.
type CleanupPreviewStop = 'stopped' | 'no_stop' | 'failed';

// The repo's `stop`, when its `deploy.yaml` names one. Never throws: a preview
// left running is logged, and the worktree goes anyway.
async function stopPreview(
  ports: PreviewPorts,
  cr: ChangeRequest,
  branch: string,
): Promise<CleanupPreviewStop> {
  const log = getLogger();
  const worktreePath = cr.worktreePath;
  if (worktreePath === null) return 'no_stop';
  const outcome = await runPreviewStop(ports, {
    worktreePath,
    repositoryId: cr.repositoryId,
    crNumber: cr.crNumber,
    crSlug: cr.slug,
    branch,
  });
  switch (outcome.kind) {
    case 'stopped': {
      log.info({ changeRequestId: cr.id, command: outcome.command }, 'cleanup.preview.stopped');
      return 'stopped';
    }
    case 'no_deploy_file':
    case 'invalid_deploy_file':
    case 'no_stop': {
      return 'no_stop';
    }
    case 'no_repository':
    case 'stop_failed':
    case 'stop_errored': {
      log.warn({ changeRequestId: cr.id, ...outcome }, 'cleanup.preview.stop_failed');
      return 'failed';
    }
  }
}

// After a `stop` that succeeded, the CR's preview lease goes back and every
// waiting CR is woken. Best-effort: a lease that cannot be released here is
// the reaper's, and never stands in the way of the worktree.
async function releaseAfterStop(
  ports: PreviewPorts,
  cr: ChangeRequest,
  deps: Pick<ReleasePreviewLeaseDeps, 'deliverInput'>,
): Promise<void> {
  const log = getLogger();
  try {
    const { released, signalled } = await releasePreviewLease(
      {
        previewLeases: ports.previewLeases,
        ...deps,
        onSignalError: (workflowId, error) => {
          log.warn({ changeRequestId: cr.id, workflowId, error }, 'cleanup.preview.signal_failed');
        },
      },
      cr.id,
    );
    if (released) {
      log.info({ changeRequestId: cr.id, signalled }, 'cleanup.preview.lease_released');
    }
  } catch (error) {
    log.warn({ changeRequestId: cr.id, error }, 'cleanup.preview.lease_release_failed');
  }
}

export interface CleanupCrWorktreeInput {
  correlationId: string;
  changeRequestId: string;
}

export function makeCleanupCrWorktreeFn(
  ports: Pick<
    WorkerPorts,
    'changeRequests' | 'git' | 'repositories' | 'previewDeployer' | 'previewLeases' | 'crDocuments'
  >,
  deps: Pick<ReleasePreviewLeaseDeps, 'deliverInput'> = {},
) {
  return async function cleanupCrWorktreeFn(input: CleanupCrWorktreeInput): Promise<void> {
    return withActivity(input.correlationId, async () => {
      const log = getLogger();
      const cr = await ports.changeRequests.findById(input.changeRequestId);
      if (!cr) {
        log.warn({ changeRequestId: input.changeRequestId }, 'cleanup.cr.worktree.cr_missing');
        return;
      }
      const git = ports.git;
      await ports.crDocuments.capture(cr.id);
      // The recorded branch. Null only when creation failed before the
      // worktree existed — then there are no dev trees and no branch to drop.
      if (cr.featureBranchName === null) {
        log.warn({ changeRequestId: cr.id }, 'cleanup.cr.worktree.no_branch');
        await git.removeWorktree(cr.repositoryId, cr.id, null);
        return;
      }
      const branch = cr.featureBranchName;
      if ((await stopPreview(ports, cr, branch)) === 'stopped')
        await releaseAfterStop(ports, cr, deps);

      // Reap developers' own worktrees first (VS Code remote sessions,
      // _plans/vscode-remote-sessions.md Phase 2) — but ONLY once their work has
      // left the box. A dev worktree holds real uncommitted and unpushed work in
      // a real editor; removing it on the CR's schedule is data loss, and the CR
      // reaching completion does not prove the dev finished. Unpushed commits,
      // anything staged, unstaged or untracked (box-disk-maintenance 5.7), or an
      // unreadable tree keep the directory, loudly. It costs a stale directory;
      // the alternative costs someone's afternoon.
      for (const devUser of await git.listDevWorktrees(cr.repositoryId, cr.id)) {
        const unpushed = await git.devWorktreeUnpushed(cr.repositoryId, cr.id, branch, devUser);
        if (unpushed !== 0) {
          log.warn(
            { changeRequestId: cr.id, devUser, unpushed },
            'cleanup.cr.dev_worktree.kept_unpushed',
          );
          continue;
        }
        const devPath = await git.resolveDevWorktreePath(cr.repositoryId, cr.id, devUser);
        const work = await git.worktreeLocalWork(devPath);
        if (!holdsNoLocalWork(work)) {
          log.warn(
            { changeRequestId: cr.id, devUser, work },
            'cleanup.cr.dev_worktree.kept_local_work',
          );
          continue;
        }
        await git.removeDevWorktree(cr.repositoryId, cr.id, devUser);
        log.info({ changeRequestId: cr.id, devUser }, 'cleanup.cr.dev_worktree.removed');
      }

      await git.removeWorktree(cr.repositoryId, cr.id, branch);
      log.info(
        { changeRequestId: cr.id, repositoryId: cr.repositoryId },
        'cleanup.cr.worktree.removed',
      );
    });
  };
}
