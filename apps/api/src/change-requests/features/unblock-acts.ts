// `unblock_cr`'s acts (_plans/dispatcher-keeps-work-moving.md 3.3, 5.1): every one an act that
// already exists, through the entry point its own tool uses, so its checks hold unchanged —
// `retry_step`'s redo of the failed step, the redo of the step it is at, `reconcile_cr`,
// `recover_cr` and the merge resolution of a conflict with the target branch. The table
// (`core/unblock/table.ts`) chooses; this only sends. A refusal by an act's own checks is
// `{ sent: false }`; only a failure to send throws.

import { errorMessage } from '@rogo/api-schemas/primitives';

import { actorFromId } from '../../shared/core/domain/actor.js';
import { CrNotControllableError } from '../../shared/core/domain/errors.js';
import { HttpError } from '../../shared/features/_shared/httpErrors.js';
import { getActivityRecordRepository } from '../core/ports/ActivityRecordRepository.port.js';
import { getBaseConflicts } from '../core/ports/BaseConflicts.port.js';
import { getCrRecovery } from '../core/ports/CrRecovery.port.js';
import type { IUnblockActs, UnblockActSent } from '../core/ports/Unblock.port.js';
import { reconcileChangeRequest } from '../core/reconcile/reconciler.js';
import { redoFromStep } from './control.js';

// An act's own refusal (a 4xx, a change request that cannot act) is a refusal, never a throw.
async function refusedOr(send: () => Promise<UnblockActSent>): Promise<UnblockActSent> {
  try {
    return await send();
  } catch (error) {
    if (error instanceof CrNotControllableError) return { sent: false, refused: error.message };
    if (error instanceof HttpError && error.statusCode < 500) {
      return { sent: false, refused: errorMessage(error) };
    }
    throw error;
  }
}

export const unblockActs: IUnblockActs = {
  // `retry_step`: the failed step again (the one redo, of that step alone), the refused submit's
  // reason as its instructions.
  async retryStep(changeRequestId, { failedRecordId, feedback }, by) {
    return refusedOr(async () => {
      const records = await getActivityRecordRepository().listForChangeRequest(changeRequestId);
      const record = records.find((r) => r.id === failedRecordId);
      if (record === undefined) {
        return { sent: false, refused: `no activity record ${failedRecordId} of it` };
      }
      const result = await redoFromStep(
        changeRequestId,
        {
          activityType: record.activityType,
          ...(record.phaseId !== null && { phaseId: record.phaseId }),
          ...(feedback !== null && feedback.trim() !== '' && { instructions: feedback }),
        },
        actorFromId(by),
      );
      return {
        sent: true,
        detail: `redo #${String(result.requestNumber)} of ${record.activityType}`,
      };
    });
  },

  async rerunStep(changeRequestId, { activityType, phaseId }, by) {
    return refusedOr(async () => {
      const result = await redoFromStep(
        changeRequestId,
        { activityType, ...(phaseId !== null && { phaseId }) },
        actorFromId(by),
      );
      return { sent: true, detail: `redo #${String(result.requestNumber)} of ${activityType}` };
    });
  },

  async reconcile(changeRequestId, by) {
    const result = await reconcileChangeRequest(changeRequestId, { sync: true });
    return {
      sent: true,
      detail: `reconciled by ${by}: ${String(result.done)} of ${String(result.scanned)} pending tickets settled`,
    };
  },

  // `recover_cr`, on the cause its own check names now and the run it names (a run that took its
  // place refuses STALE).
  async recover(changeRequestId, { cause }, by) {
    const check = await getCrRecovery().check(changeRequestId);
    if (check.cause !== cause || check.runId === null) {
      return {
        sent: false,
        refused: `recover_cr finds ${check.cause ?? 'no cause'} now, not ${cause}`,
      };
    }
    const outcome = await getCrRecovery().recover(changeRequestId, {
      cause,
      expectedRunId: check.runId,
      by: actorFromId(by),
    });
    return outcome.status === 'refused'
      ? { sent: false, refused: outcome.says }
      : { sent: true, detail: outcome.says };
  },

  // The merge resolution: a failed proposal of the open conflict asked again. The items are
  // still a person's to decide (`resolve_conflict`).
  async mergeResolution(changeRequestId) {
    const conflict = await getBaseConflicts().current(changeRequestId);
    if (conflict === null) return { sent: false, refused: 'no merge conflict is open' };
    const requeued = await getBaseConflicts().requeueProposal(conflict.id, null);
    return requeued
      ? {
          sent: true,
          detail:
            'its merge resolution is proposed again; a person decides each item (resolve_conflict)',
        }
      : {
          sent: false,
          refused:
            'its merge resolution is queued, running or proposed already; a person decides each item (resolve_conflict)',
        };
  },
};
