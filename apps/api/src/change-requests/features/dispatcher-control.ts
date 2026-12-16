// The Dispatcher's pause/unpause adapter. Read the committed checkpoint before delivering a
// typed input; automated unpause never releases a park or grants an exhausted gate new rounds.

import { isTerminalCrStatus } from '@rogo/api-schemas';
import type {
  ControlSent,
  DesignRedoStep,
  IDispatcherControl,
  ReleaseControlOptions,
  ResumeRefusal,
} from '../../dispatch/core/ports/DispatcherControl.port.js';
import {
  getStartAdmission,
  type StartWaitsFor,
} from '../../dispatch/core/ports/StartAdmission.port.js';
import { getLogger } from '../../logger.js';
import type { ActionAuditContext } from '../../shared/core/domain/action-audit.js';
import { actorFromId } from '../../shared/core/domain/actor.js';
import { CrNotControllableError } from '../../shared/core/domain/errors.js';
import { HttpError } from '../../shared/features/_shared/httpErrors.js';
import { readCrStateView } from '../core/pipeline/read-cr-state-view.js';
import {
  ReleaseRefusedError,
  releaseChangeRequest,
} from '../core/pipeline/release-change-request.js';
import type { CrStateView } from '../core/state/view.js';
import { type ControlSignal, redoFromStep, sendControlSignal } from './control.js';

// The reason the workflow's pause gate writes `paused` with (`gateOnPause`). Any other reason for
// a `paused` write is not a pause gate — a park while paused writes its own.
export const PAUSE_GATE_REASON = 'pause signal';

// Why the change request's row says it has no run to control; null while it does.
async function rowRefusal(changeRequestId: string): Promise<string | null> {
  const view = await readCrStateView(changeRequestId);
  if (view === null) return 'no such change request';
  if (view.status === 'draft') return 'the change request has not started';
  if (isTerminalCrStatus(view.status)) return `the change request is ${view.status}`;
  return null;
}

async function liveStatus(changeRequestId: string): Promise<CrStateView | string> {
  const live = await readCrStateView(changeRequestId);
  return live ?? 'no such change request';
}

// Parked on a person: a block, a parked gate — or a person's step-in (04-join-any-session), which
// the Dispatcher never pauses or resumes. Read off the live `steppedIn`, not the status: while
// paused the status is `paused` (a pause ranks first), so the status alone misses it.
function parked(live: CrStateView): boolean {
  return (
    live.status === 'blocked' ||
    (live.parkedGate ?? null) !== null ||
    (live.steppedIn ?? null) !== null
  );
}

// Why the running workflow may not be paused by the Dispatcher; null when it may.
function pauseRefusal(live: CrStateView): string | null {
  if (isTerminalCrStatus(live.status)) return `the workflow is ${live.status}`;
  if (live.isPaused || live.status === 'paused') return 'the workflow is paused already';
  if (parked(live)) return 'the workflow is parked: its park waits for a person';
  return null;
}

// Why the running workflow may not be resumed by the Dispatcher; null when it waits at its pause
// gate and nowhere else.
function resumeRefusal(_changeRequestId: string, live: CrStateView): string | null {
  if (isTerminalCrStatus(live.status)) return `the workflow is ${live.status}`;
  if (live.state.park?.kind === 'stop_point') return 'it waits at its stop point: release it';
  if (!live.isPaused) return 'the workflow is not paused';
  if (live.state.park !== null) return 'the workflow is parked: a Resume would release its park';
  return live.status === 'paused'
    ? null
    : `the pause has not taken hold: the workflow is ${live.status}`;
}

async function send(
  changeRequestId: string,
  signal: ControlSignal,
  by: string,
  audit?: ActionAuditContext,
) {
  try {
    // Without a context, the call the Dispatcher's own pass always made.
    await (audit === undefined
      ? sendControlSignal(changeRequestId, signal, by)
      : sendControlSignal(changeRequestId, signal, by, audit));
    return { sent: true } as const;
  } catch (error) {
    if (error instanceof CrNotControllableError) return { sent: false, refused: error.message };
    if (error instanceof HttpError && error.statusCode === 404) {
      return { sent: false, refused: error.message };
    }
    throw error;
  }
}

// The Dispatcher's actor: a pause it owns is the one it resumes by itself.
const DISPATCHER_BY = 'system:dispatcher';

// A person's release let through a hold (`heldBy`, `releaseChangeRequest`): paused at once as the
// Dispatcher's pause, recorded with what it waits for — so the page and the read tools say why it
// is paused, the Dispatcher resumes it once that work lands, and a person's Resume runs it anyway.
// Whether the pause was sent; a failure is logged with its cause, and the release stands.
export async function pauseHeldRelease(
  changeRequestId: string,
  heldBy: readonly StartWaitsFor[],
): Promise<boolean> {
  if (heldBy.length === 0) return false;
  try {
    await sendControlSignal(changeRequestId, 'pause', DISPATCHER_BY);
    await getStartAdmission().recordHeldPause(
      changeRequestId,
      heldBy.map((w) => w.changeRequestId),
    );
    return true;
  } catch (error) {
    getLogger().warn(
      { err: error, changeRequestId, heldBy: heldBy.map((w) => w.ref) },
      'cr.release.held_pause_failed',
    );
    return false;
  }
}

// The activity a design step is redone at (10): the high-level design is the architect's.
const DESIGN_ACTIVITY: ReadonlyMap<DesignRedoStep, string> = new Map([
  ['high_level_design', 'solution_architect'],
  ['detailed_design', 'detailed_design'],
]);

export class ControlDispatcherControl implements IDispatcherControl {
  async release(
    changeRequestId: string,
    by: string,
    options: ReleaseControlOptions,
  ): Promise<ControlSent> {
    try {
      await releaseChangeRequest(changeRequestId, {
        by,
        acknowledged: false,
        maxImplementing: options.maxImplementing,
        ...(options.resend === true && { resend: true }),
      });
      return { sent: true };
    } catch (error) {
      if (error instanceof ReleaseRefusedError)
        return {
          sent: false,
          refused: error.message,
          detail: {
            code: error.refusal,
            reason: error.reason,
            waitsFor: error.waitsFor.map((w) => w.ref),
            ...(error.detail === null ? {} : { admission: error.detail }),
          },
        };
      throw error;
    }
  }

  async redoDesign(
    changeRequestId: string,
    step: DesignRedoStep,
    by: string,
    note: string | null,
  ): Promise<ControlSent> {
    // The Dispatcher's own redo (act 5): `by` names a person or a System, never a person through a
    // model (11's `person_via_model`, which no Dispatcher act carries). The one redo
    // (`CrRecovery.redoFrom`): the run it is on is replaced by the next generation's, from the
    // design step; its refusals (`RedoRefusedError`) are the Dispatcher's `refused`.
    const actor = actorFromId(by);
    if (actor.kind === 'person_via_model') {
      return { sent: false, refused: 'A redo through a model is not a Dispatcher act.' };
    }
    try {
      await redoFromStep(
        changeRequestId,
        {
          activityType: DESIGN_ACTIVITY.get(step) ?? step,
          updateBase: true,
          ...(note !== null && note.trim() !== '' && { instructions: note }),
        },
        actor,
      );
      return { sent: true };
    } catch (error) {
      if (error instanceof CrNotControllableError) return { sent: false, refused: error.message };
      if (error instanceof HttpError && error.statusCode < 500) {
        return { sent: false, refused: error.message };
      }
      throw error;
    }
  }

  async pause(changeRequestId: string, by: string): Promise<ControlSent> {
    const row = await rowRefusal(changeRequestId);
    if (row !== null) return { sent: false, refused: row };
    const live = await liveStatus(changeRequestId);
    if (typeof live === 'string') return { sent: false, refused: live };
    const refused = pauseRefusal(live);
    if (refused !== null) return { sent: false, refused };
    return send(changeRequestId, 'pause', by);
  }

  async resume(
    changeRequestId: string,
    by: string,
    audit?: ActionAuditContext,
  ): Promise<ControlSent> {
    const refusal = await this.resumable(changeRequestId);
    if (refusal !== null) return { sent: false, ...refusal };
    return send(changeRequestId, 'resume', by, audit);
  }

  async resumable(changeRequestId: string): Promise<ResumeRefusal> {
    const row = await rowRefusal(changeRequestId);
    if (row !== null) return { refused: row };
    const live = await liveStatus(changeRequestId);
    if (typeof live === 'string') return { refused: live };
    const refused = resumeRefusal(changeRequestId, live);
    if (refused === null) return null;
    // Not paused at all: a person resumed it, so the Dispatcher's pause is over.
    const notPaused = !isTerminalCrStatus(live.status) && !live.isPaused;
    return notPaused ? { refused, notPaused: true } : { refused };
  }
}
