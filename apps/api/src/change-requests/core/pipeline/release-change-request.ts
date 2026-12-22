import { getWorkItemChangeRequests } from '../../../work-tracking/core/ports/WorkItemChangeRequests.port.js';
import { writeRequirements } from './requirements-writer.js';
// The one way a change request waiting at its stop point goes on into implementation
// (_plans/mvp-rework/10-cr-orchestration.md, "Release and redo"): `POST
// /api/change-requests/:id/release` (a person) and the Dispatcher's `DispatcherControl.release` both
// call this.
//
// 1. Its projected state names the exact stop arrival (generation, epoch and park id).
// 2. The release admission (`StartAdmission.admitRelease`) decides, under the customer's admission
//    lock, whether it may go beside the implementing work — the overlap hold, the switch, and for the
//    Dispatcher its repository's implementation cap — and claims the release (`released_by`,
//    `released_at`) when it may. Refused: `ReleaseRefusedError` with the code and what it waits for.
// 3. A durable stop_release input carries that arrival. Pending and unconfirmed delivery retains
//    capacity because reconciliation can deliver it later, even if the worker is down now. An
//    explicit refusal returns only this exact new claim. A resend must pass admission for that
//    same arrival; an earlier stop's claim cannot bypass admission after redo.
//    A person's release is a command (`command`): a hold never refuses it. It is released, and
//    what held it comes back as `heldBy`, for the route to pause it as the Dispatcher's pause
//    (`pauseHeldRelease`) — it waits for that work, and a person's Resume runs it anyway.
// 4. The audit line `cr.release_requested`, and the page's refetch (`cr.released`).

import {
  type ReleaseOptions as AdmissionOptions,
  getStartAdmission,
  type ReleaseRefusal,
  type StartHoldReason,
  type StartWaitsFor,
} from '../../../dispatch/core/ports/StartAdmission.port.js';
import { agentField } from '../../../platform/core/audit/action.js';
import { emitAudit } from '../../../platform/core/ports/AuditEmitter.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';
import {
  ChangeRequestNotFoundError,
  CrNotControllableError,
  DomainError,
} from '../../../shared/core/domain/errors.js';
import { type StopArrival, stopArrivalOf } from '../domain/stop-arrival.js';
import { workflowIdFor } from '../domain/workflow-id.js';
import { getChangeRequestService } from '../ports/ChangeRequestService.port.js';
import { getCrChangeNotifier } from '../ports/CrChangeNotifier.port.js';
import { getCrStateReader } from '../ports/CrStateReader.port.js';
import { requireCrInput } from '../state/control-inputs.js';

const ROGO = Viewer.rogo('a change request run reads what its steps need');

export class ReleaseRefusedError extends DomainError {
  constructor(
    readonly refusal: ReleaseRefusal,
    message: string,
    readonly reason: StartHoldReason | null = null,
    readonly waitsFor: StartWaitsFor[] = [],
    // The admission's own detail (which check, the degree, the pair, why), kept whole.
    readonly detail: {
      degree: number | null;
      allowance: number;
      pairKey: string | null;
      reason: string;
    } | null = null,
  ) {
    super(message);
    this.name = 'ReleaseRefusedError';
  }
}

export interface ReleaseOptions {
  // Who releases it: an actor id (`actorId`), the claim's `released_by`.
  by: string;
  // A person said release it anyway: a hold warns, and with the Dispatcher switched off lets it go.
  acknowledged: boolean;
  // A person's release: a command, never refused by a hold (`StartAdmission.port.ts`).
  command?: boolean;
  // The Dispatcher's release: its repository's `dispatcher.maxImplementing` (0: no cap).
  maxImplementing?: number;
  // The Dispatcher's pass: a change request still waiting whose release it already claimed (the
  // signal's outcome unknown) gets the same arrival's release again, with no new claim.
  resend?: boolean;
  // An agent's act (the agent interface): onto the audit line.
  audit?: ActionAuditContext;
}

export async function releaseChangeRequest(
  changeRequestId: string,
  options: ReleaseOptions,
): Promise<{ workflowId: string; heldBy: StartWaitsFor[] }> {
  const crs = getChangeRequestService();
  const cr = await crs.findById(changeRequestId);
  if (cr === null) throw new ChangeRequestNotFoundError(changeRequestId);
  const { by } = options;
  const projection = await getCrStateReader().read(changeRequestId);
  const state = projection?.state;
  const arrival = state === undefined ? null : stopArrivalOf(state);
  if (projection === null || arrival === null) {
    throw new ReleaseRefusedError(
      'NOT_AT_STOP_POINT',
      `CR-${String(cr.crNumber)} is not waiting at its stop point`,
    );
  }
  const admission = await getStartAdmission().admitRelease(
    changeRequestId,
    admissionOptions(options, arrival),
    ROGO,
  );
  if (!admission.admitted) {
    throw new ReleaseRefusedError(
      admission.code,
      refusalMessage(cr.crNumber, admission.code, admission.waitsFor, admission.detail),
      admission.reason,
      admission.waitsFor,
      admission.detail ?? null,
    );
  }
  const heldBy = admission.heldBy ?? [];
  const workflowId = workflowIdFor(changeRequestId);
  // Refresh after admission, before the release input can advance the run. A failed write has
  // sent no input, so the resource claim can be returned and retried safely.
  try {
    const carried = await getWorkItemChangeRequests().carried(cr.id, cr.repositoryId, ROGO);
    await crs.recordCarried(cr.id, carried);
    if (cr.worktreePath !== null) await writeRequirements(cr, carried, true);
  } catch (error) {
    if (admission.reused !== true) await crs.giveBackRelease(changeRequestId, by, arrival);
    throw error;
  }
  try {
    await requireCrInput({
      changeRequestId,
      projection,
      action: { kind: 'stop_release', epoch: arrival.epoch },
      data: { by },
    });
  } catch (error) {
    // Pending delivery can still be reconciled after an unavailable worker returns.
    if (admission.reused !== true && error instanceof CrNotControllableError)
      await crs.giveBackRelease(changeRequestId, by, arrival);
    throw error;
  }
  emitAudit({
    type: 'cr.release_requested',
    subject: { changeRequestId },
    payload: {
      by,
      acknowledged: options.acknowledged,
      epoch: arrival.epoch,
      ...(admission.reused === true && { resent: true }),
      ...(heldBy.length > 0 && { heldBy: heldBy.map((w) => w.ref) }),
      ...agentField(options.audit, 'done'),
    },
  });
  await getCrChangeNotifier().bump(changeRequestId, 'cr.released');
  return { workflowId, heldBy };
}

function admissionOptions(options: ReleaseOptions, arrival: StopArrival): AdmissionOptions {
  return {
    by: options.by,
    arrival,
    acknowledged: options.acknowledged,
    ...(options.command === true && { command: true }),
    ...(options.resend === true && { resend: true }),
    ...(options.maxImplementing !== undefined && { maxImplementing: options.maxImplementing }),
  };
}

function refusalMessage(
  crNumber: number,
  code: ReleaseRefusal,
  waitsFor: readonly StartWaitsFor[],
  detail?: { degree: number | null; allowance: number; pairKey: string | null; reason: string },
): string {
  const ref = `CR-${String(crNumber)}`;
  const refs = waitsFor.map((w) => w.ref).join(', ');
  switch (code) {
    case 'NOT_AT_STOP_POINT': {
      return `${ref} is not waiting at its stop point`;
    }
    case 'ALREADY_RELEASED': {
      return `${ref} is already released into implementation`;
    }
    case 'IMPLEMENTATION_CAP': {
      return `${ref}'s repository already implements as many change requests as it may at once`;
    }
    case 'STEPPED_IN': {
      return `${ref} is stepped into; only the person may carry it on`;
    }
    case 'PREDECESSOR_WAIT': {
      return `${ref} waits for its predecessors' merges to be seen (${refs})`;
    }
    case 'PREDECESSOR_ENDED': {
      return `${ref} has a failed or cancelled predecessor; a person must decide whether it may go on`;
    }
    case 'NO_SCORE': {
      const why = detail === undefined ? '' : `: ${detail.reason}`;
      return `${ref} has no current overlap score and waits for scoring${why}`;
    }
    case 'OVERLAP_COLLISION': {
      return `${ref} collides with implementing work (${refs}): ${detail?.reason ?? 'overlap degree 5'}`;
    }
    case 'OVERLAP_DEGREE': {
      return `${ref} overlaps implementing work (${refs}) at degree ${String(detail?.degree ?? '?')}, above allowance ${String(detail?.allowance ?? '?')}: ${detail?.reason ?? 'overlap'}`;
    }
    case 'OVERLAP_HELD': {
      return `${ref} meets implementing work (${refs}). It waits until that work lands, or until a person lets them run together.`;
    }
    case 'OVERLAP_WARNING': {
      const which = refs === '' ? '' : ` (${refs})`;
      return `${ref} meets implementing work${which}. Release it anyway, or wait until that work lands.`;
    }
  }
}
