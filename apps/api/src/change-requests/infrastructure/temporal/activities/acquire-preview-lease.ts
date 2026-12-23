// One try at a preview lease before `preview_deploy` runs
// (_plans/rogo-preview-cap-and-build.md, 2.1). The wait itself lives in the
// workflow (`cr-workflow.ts`, behind `wf.patched('preview-slot-wait')`): this
// only asks once and says what it found.
//
//   no `_rogo/deploy.yaml`     → not_needed (the step skips; nothing to cap)
//   an invalid one             → not_needed (`preview_deploy` reports the
//                                parse error itself); either way a `waiting`
//                                row from an earlier try goes (never a held one)
//   otherwise                  → `tryAcquire` at the live
//                                `review-and-ship.previews.maxConcurrent`:
//                                taken, or waiting with the holders
//
// The file is read from the same worktree path `preview_deploy` reads it from
// (`ContextGatherer`: `git.resolveWorktreePath`), so the two never disagree.
//
// Entering the wait (a `waiting` answer with no row before) and leaving it (a
// `taken` answer over a `waiting` row) bump the CR's revision, so the page
// reads its `previewWait` again (4.2).
//
// Repeat property (system proxy, unbounded retry): idempotent — a second call
// re-reads the same file and asks the store again; re-acquiring a held lease
// is `taken` (it refreshes the attempt's start), and a waiting row stays one.
// A repeated bump is one more refetch, never a wrong page.

import { PREVIEW_MAX_CONCURRENT } from '../../../../platform/core/domain/settings/review-and-ship.js';
import { ChangeRequestNotFoundError } from '../../../../shared/core/domain/errors.js';
import type { WorkerPorts } from '../../../../shared/infrastructure/temporal/worker-ports.js';
import { workflowIdFor } from '../../../core/domain/workflow-id.js';
import type { PreviewLeaseHolder } from '../../../core/ports/PreviewLeaseStore.port.js';
import { releaseWaitingLease } from '../../../core/preview-leases/leave-wait.js';
import { readDeployFileAt } from '../../../core/preview-leases/stop-preview.js';

import { withActivity } from './_correlation.js';

export interface AcquirePreviewLeaseInput {
  correlationId: string;
  changeRequestId: string;
}

export type AcquirePreviewLeaseResult =
  | { kind: 'not_needed' }
  | { kind: 'taken' }
  // `since`: when this CR started waiting (the lease row's `requestedAt`,
  // ISO) — the workflow publishes it on `cr.preview.waiting` and must not read
  // a clock itself.
  | { kind: 'waiting'; holders: PreviewLeaseHolder[]; max: number; since: string };

export function makeAcquirePreviewLeaseFn(
  ports: Pick<WorkerPorts, 'changeRequests' | 'git' | 'previewLeases' | 'settings' | 'crChanges'>,
) {
  return function acquirePreviewLeaseFn(
    input: AcquirePreviewLeaseInput,
  ): Promise<AcquirePreviewLeaseResult> {
    return withActivity(input.correlationId, async () => {
      const cr = await ports.changeRequests.findById(input.changeRequestId);
      if (!cr) throw new ChangeRequestNotFoundError(input.changeRequestId);
      const worktreePath = await ports.git.resolveWorktreePath(cr.repositoryId, cr.id);
      const file = await readDeployFileAt(worktreePath);
      if (file.kind !== 'ok' || file.settings.command === undefined) {
        // An earlier try waited and the file has since gone (or broken): that
        // wait is over. A held lease stays — its preview may still exist.
        if (await releaseWaitingLease(ports.previewLeases, cr.id)) {
          await ports.crChanges.bump(cr.id, 'preview.slot_taken');
        }
        return { kind: 'not_needed' };
      }

      const max = await ports.settings.get(PREVIEW_MAX_CONCURRENT);
      const result = await ports.previewLeases.tryAcquire({
        changeRequestId: cr.id,
        repositoryId: cr.repositoryId,
        workflowId: workflowIdFor(cr.id),
        max,
      });
      if (result.taken) {
        if (result.previous === 'waiting') await ports.crChanges.bump(cr.id, 'preview.slot_taken');
        return { kind: 'taken' };
      }
      if (result.previous === null) await ports.crChanges.bump(cr.id, 'preview.waiting');
      const lease = await ports.previewLeases.find(cr.id);
      const since = (lease?.requestedAt ?? new Date()).toISOString();
      return { kind: 'waiting', holders: result.holders, max, since };
    });
  };
}
