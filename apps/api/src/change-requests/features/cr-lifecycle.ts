// A change request's draft-and-lifecycle operations, lifted out of their routes in
// `change-requests.routes.ts` so the agent interface's tools (`edit_draft`, `delete_draft`,
// `start_cr`; _plans/change-request-agent-interface.md 4.6) run the very same code. The routes
// are thin wrappers; every HTTP answer is unchanged. Each throws what its route threw: an
// HttpError (404 not found, 409 `CR_NOT_EDITABLE`), or a domain error the CR routes'
// `toHttpError` maps (a start's refusals).

import { crLogger, getLogger } from '../../logger.js';
import { getRepositoryService } from '../../organization/core/ports/RepositoryService.port.js';
import type { Viewer } from '../../shared/core/domain/access-scope.js';
import { actorId, type RecordedActor } from '../../shared/core/domain/actor.js';
import type { ChangeRequest } from '../../shared/core/domain/types/change-request.js';
import { getWorkflowEngine } from '../../shared/core/ports/WorkflowEngine.port.js';
import { HttpError, notFound } from '../../shared/features/_shared/httpErrors.js';
import { getWorkItemChangeRequests } from '../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { firstStepKeyOf } from '../core/agent-interface/recovery.js';
import { workflowIdFor } from '../core/domain/workflow-id.js';
import {
  RestartStrandedRefusedError,
  resetStrandedChangeRequest,
} from '../core/pipeline/restart-stranded.js';
import { startChangeRequest } from '../core/pipeline/start-change-request.js';
import {
  type ChangeRequestDetailsPatch,
  getChangeRequestService,
} from '../core/ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../core/ports/CrChangeNotifier.port.js';
import { getCrRecovery } from '../core/ports/CrRecovery.port.js';
import { getCrStateReader } from '../core/ports/CrStateReader.port.js';
import { getPreviewDeployer } from '../core/ports/PreviewDeployer.port.js';
import { getPreviewLeaseStore } from '../core/ports/PreviewLeaseStore.port.js';
import { getRequestFiles } from '../core/ports/RequestFiles.port.js';
import { releasePreviewLease } from '../core/preview-leases/release.js';
import { runPreviewStop } from '../core/preview-leases/stop-preview.js';
import { stopWorkflowForDelete } from './control.js';

// The request text stays editable while the CR is a draft. Once it starts, its intake documents
// are what every step reads and the text freezes. Returns the change request with the revision
// the bump wrote.
export async function updateDraftDetails(
  id: string,
  patch: ChangeRequestDetailsPatch,
  by: RecordedActor,
): Promise<ChangeRequest> {
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);

  if (cr.status !== 'draft') {
    throw new HttpError(
      409,
      'CR_NOT_EDITABLE',
      `change request ${id} is not editable in status '${cr.status}'`,
      undefined,
      {
        retriable: false,
        remediation: 'the request text is editable while the CR is a draft',
      },
    );
  }

  const updated = await getChangeRequestService().updateDetails(id, patch);
  getLogger().info(
    { changeRequestId: id, fields: Object.keys(patch), by: actorId(by) },
    'cr.details.edited',
  );
  // The response carries the revision the bump wrote, not the one the
  // row had before it — a client comparing revisions must see the latest.
  const revision = await getCrChangeNotifier().bump(id, 'cr.details');
  return revision === null ? updated : { ...updated, revision };
}

// The CR's preview goes before its worktree does (_plans/rogo-preview-cap-and-build.md,
// 3.4): the repo's `stop` runs from the worktree, which `delete` removes. Never
// throws — a preview left running is logged and the delete goes on; the leftover
// reaper finds what is left by its labels.
async function stopPreviewForDelete(cr: ChangeRequest): Promise<void> {
  if (cr.worktreePath === null || cr.featureBranchName === null) return;
  const outcome = await runPreviewStop(
    {
      // Resolved only when there is a `stop` to run.
      previewDeployer: { stop: (worktree, opts) => getPreviewDeployer().stop(worktree, opts) },
      repositories: getRepositoryService(),
    },
    {
      worktreePath: cr.worktreePath,
      repositoryId: cr.repositoryId,
      crNumber: cr.crNumber,
      crSlug: cr.slug,
      branch: cr.featureBranchName,
    },
  );
  if (outcome.kind === 'stopped') {
    getLogger().info(
      { changeRequestId: cr.id, command: outcome.command },
      'cr.delete.preview.stopped',
    );
  } else if (
    outcome.kind === 'stop_failed' ||
    outcome.kind === 'stop_errored' ||
    outcome.kind === 'no_repository'
  ) {
    crLogger(cr.id).warn({ ...outcome }, 'cr.delete.preview.stop_failed');
  }
}

// After the row is gone its lease is too (the FK cascade); releasing still
// wakes every CR waiting for a preview lease. Best-effort: a waiter that
// misses it re-checks on its own fallback.
async function releasePreviewLeaseAfterDelete(id: string): Promise<void> {
  try {
    await releasePreviewLease(
      {
        previewLeases: getPreviewLeaseStore(),
        onSignalError: (workflowId, error) => {
          getLogger().warn(
            { changeRequestId: id, workflowId, err: error },
            'cr.delete.preview.signal_failed',
          );
        },
      },
      id,
    );
  } catch (error) {
    crLogger(id).warn({ err: error }, 'cr.delete.preview.lease_release_failed');
  }
}

// Delete a change request: its run stopped before the row and worktree go away — otherwise the
// workflow keeps executing against a CR that no longer exists — its preview stopped, the row
// deleted, and its preview lease's waiters woken. 404 when there is no such change request.
export async function deleteChangeRequest(id: string, by: RecordedActor): Promise<void> {
  const existing = await getChangeRequestService().findById(id);
  if (!existing) throw notFound('ChangeRequest', id);
  await stopWorkflowForDelete(id);
  await stopPreviewForDelete(existing);
  await getChangeRequestService().delete(id);
  await getRequestFiles().release(id);
  await releasePreviewLeaseAfterDelete(id);
  crLogger(id).info({ status: existing.status, by: actorId(by) }, 'cr.deleted');
}

// Restart a change request stranded on an older workflow version (`resetStrandedChangeRequest`):
// back to a draft with its intake intact, then started as any draft is. A start the admission
// refuses leaves it a draft, to be started from the page.
export async function restartStrandedCr(
  id: string,
  by: RecordedActor,
  viewer: Viewer,
): Promise<{ workflowId: string; correlationId: string }> {
  await resetStrandedChangeRequest(id, actorId(by));
  crLogger(id).info({ by: actorId(by) }, 'cr.restarted_from_old_version');
  return startCr(id, { by, anyway: false }, viewer);
}

// The page's Restart (`POST /:id/restart`): Redo from the first step. A change request with no
// state record (stranded on an older workflow version) goes back to a draft and starts again
// (`restartStrandedCr`: the one redo needs a state record); any other started, non-completed one —
// running, parked, failed or cancelled — is `redoFrom` its first CR step, on the run the person saw
// (`expectedRunId`; without it, the current run): its open run terminated, every step run again in
// the next generation. A refusal is a 409 `RESTART_REFUSED` with why.
export async function restartCr(
  id: string,
  by: RecordedActor,
  viewer: Viewer,
  options: { expectedRunId?: string } = {},
): Promise<{ workflowId: string }> {
  if ((await getCrStateReader().read(id)) === null) {
    const { workflowId } = await restartStrandedCr(id, by, viewer);
    return { workflowId };
  }
  const refuse = (says: string) => new RestartStrandedRefusedError(id, says, 'none');
  const definition = await getChangeRequestService().readDefinition(id);
  const stepKey = definition === null ? null : firstStepKeyOf(definition);
  if (stepKey === null) {
    throw refuse('It has no recorded definition to run again; nothing was done.');
  }
  const expectedRunId = options.expectedRunId ?? (await currentRunOf(id));
  if (expectedRunId === null) throw refuse('Temporal has no workflow for it; nothing was done.');
  const outcome = await getCrRecovery().redoFrom(id, {
    stepKey,
    expectedRunId,
    instructions: null,
    updateBase: false,
    // A restart runs every step again, so it runs them as they are today.
    currentDefinition: true,
    previewToken: null,
    by,
  });
  if (outcome.status === 'refused') throw refuse(outcome.says);
  crLogger(id).info(
    { by: actorId(by), runId: outcome.runId, result: outcome.status },
    'cr.restarted_from_first_step',
  );
  return { workflowId: workflowIdFor(id) };
}

// The change request's current workflow run, or null when Temporal has none. Temporal not
// answering is a refusal: nothing was done.
async function currentRunOf(id: string): Promise<string | null> {
  try {
    const run = await getWorkflowEngine().describeRun(workflowIdFor(id));
    return run?.runId ?? null;
  } catch (error) {
    crLogger(id).warn({ err: error }, 'cr.restart.temporal_describe_failed');
    throw new RestartStrandedRefusedError(
      id,
      'Temporal could not be asked; nothing was done.',
      'retry once Temporal answers',
    );
  }
}

// Start a change request (`startChangeRequest`, the one way a CR starts). A draft with a work
// item goes through the chain (`startLinked`, refused while it waits; `anyway` is Start anyway);
// one with none starts with nothing carried. Throws 404 when there is no such change request, and
// the start's refusals (`StartRefusedError`, `CrNotStartableError`, …) for `toHttpError`.
export async function startCr(
  id: string,
  options: { by: RecordedActor; anyway: boolean },
  viewer: Viewer,
): Promise<{ workflowId: string; correlationId: string }> {
  const { by, anyway } = options;
  const cr = await getChangeRequestService().findById(id);
  if (!cr) throw notFound('ChangeRequest', id);
  const owners = await getWorkItemChangeRequests().workItemsOf([id], viewer);
  const linked = owners.has(id);
  return linked
    ? getWorkItemChangeRequests().startLinked(id, { by, anyway }, viewer)
    : startChangeRequest(id, { by, acknowledged: anyway });
}
