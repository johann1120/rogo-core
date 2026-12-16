// A `preview_deploy` that failed — non-zero exit, no `PREVIEW_URL=`, a
// start-to-close or heartbeat timeout — may have left half a preview behind
// while its lease is held (_plans/rogo-preview-cap-and-build.md, 2.5). This
// runs the repo's `stop` when its `_rogo/deploy.yaml` names one and gives the
// lease back ONLY when that `stop` exited 0: a failed or missing `stop` is no
// proof the preview is gone, so the lease stays for the leftover reaper (3.2),
// which retries the teardown. The workflow calls it on the patched path only,
// and only when it took a lease for the attempt.
//
// The worktree path is the one `preview_deploy` ran in
// (`git.resolveWorktreePath`, as `ContextGatherer` resolves it).
//
// Repeat property (system proxy, unbounded retry): idempotent — a repo's
// `stop` takes down what is there and succeeds on nothing (it already runs on
// both completion and cancel); `releasePreviewLease` removes the row if any
// and signals whoever waits. Only a port lookup throws (and is retried); a
// `stop` that fails or throws is an outcome, never a throw.

import { getLogger } from '../../../../logger.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import {
  type ReleasePreviewLeaseDeps,
  releasePreviewLease,
} from '../../../core/preview-leases/release.js';
import {
  type PreviewStopOutcome,
  runPreviewStop,
} from '../../../core/preview-leases/stop-preview.js';

import { withActivity } from './_correlation.js';

export interface StopFailedPreviewInput {
  correlationId: string;
  changeRequestId: string;
}

export interface StopFailedPreviewResult {
  // What the `stop` did; `no_branch` when the CR has no branch recorded (no
  // deploy can have run then).
  stop: PreviewStopOutcome | { kind: 'no_branch' };
  // Whether a lease row was removed — false whenever the `stop` did not succeed.
  released: boolean;
  // The waiting workflows woken by the release.
  signalled: string[];
}

export function makeStopFailedPreviewFn(
  ports: Pick<
    WorkerPorts,
    'changeRequests' | 'git' | 'repositories' | 'previewDeployer' | 'previewLeases'
  >,
  deps: Pick<ReleasePreviewLeaseDeps, 'deliverInput'> = {},
) {
  return function stopFailedPreviewFn(
    input: StopFailedPreviewInput,
  ): Promise<StopFailedPreviewResult> {
    return withActivity(input.correlationId, async () => {
      const log = getLogger();
      const cr = await ports.changeRequests.findById(input.changeRequestId);
      if (!cr) throw new ChangeRequestNotFoundError(input.changeRequestId);
      if (cr.featureBranchName === null) {
        return { stop: { kind: 'no_branch' }, released: false, signalled: [] };
      }
      const worktreePath = await ports.git.resolveWorktreePath(cr.repositoryId, cr.id);
      const stop = await runPreviewStop(ports, {
        worktreePath,
        repositoryId: cr.repositoryId,
        crNumber: cr.crNumber,
        crSlug: cr.slug,
        branch: cr.featureBranchName,
      });
      if (stop.kind !== 'stopped') {
        log.warn({ changeRequestId: cr.id, stop }, 'preview.failed_deploy.lease_kept');
        return { stop, released: false, signalled: [] };
      }
      const { released, signalled } = await releasePreviewLease(
        {
          previewLeases: ports.previewLeases,
          ...deps,
          onSignalError: (workflowId, error) => {
            log.warn({ changeRequestId: cr.id, workflowId, error }, 'preview.lease.signal_failed');
          },
        },
        cr.id,
      );
      log.info(
        { changeRequestId: cr.id, command: stop.command, released, signalled },
        'preview.failed_deploy.stopped',
      );
      return { stop, released, signalled };
    });
  };
}
