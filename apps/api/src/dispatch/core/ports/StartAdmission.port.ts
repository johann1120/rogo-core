import type { StopPointSource } from '@rogo/api-schemas';
// Start admission (_plans/functional-areas/functional-area-hierarchy.md, 1.13 and 5.3): whether a
// change request may start now beside the customer's started work, and its claim when it may. The
// one start (`startChangeRequest`) asks it in place of the bare claim, so every path that starts a
// change request passes it; implemented by the Dispatcher's store adapter
// (`infrastructure/data/prisma/dispatch/PrismaStartAdmission.ts`), which decides with the overlap
// hold (`dispatch/core/overlap/hold.ts`) and claims inside one per-customer lock, so two starts at once
// are decided one after the other and the second sees the first's claim as started work.
//
// - Held (the hold module says so) and the Dispatcher switched on: refused `OVERLAP_HELD`; a
//   person's permission to run the two together is the way on.
// - Held and switched off: refused `OVERLAP_WARNING` unless `acknowledged` (a person's start
//   anyway); acknowledged, it starts.
// - Held only because its repository's code map cannot be trusted (`code_map_invalid`, no
//   blocker): `OVERLAP_WARNING` whatever the switch — it stops only what starts on its own.
// - `exempt` (the dev start routes, cr:test): no hold is read; it still claims.
// Admitted, the draft is claimed as `by` before this returns; a claim lost to another start
// rejects with `AlreadyStartedError`.

import type { StopArrival } from '../../../change-requests/core/domain/stop-arrival.js';

export type { StopArrival } from '../../../change-requests/core/domain/stop-arrival.js';

import type { StopAfter } from '../../../change-requests/core/domain/stop-point.js';
import type { Viewer } from '../../../shared/core/domain/access-scope.js';

// Why a held change request is held: it meets started work, or its repository's code map cannot
// be trusted.
export type StartHoldReason = 'overlap' | 'code_map_invalid';

// A piece of started work it waits for: its id, its reference (`CR-12`), and the waiting one's
// own functional areas where the two meet.
export interface StartWaitsFor {
  changeRequestId: string;
  ref: string;
  functionalAreas: string[];
}

export type AdmissionRefusal = 'OVERLAP_HELD' | 'OVERLAP_WARNING';

export type Admission =
  // `stopAfter`: the stop point the start was given (`dispatcher.stopAfter` at its repository,
  // _plans/mvp-rework/10-cr-orchestration.md), claimed with it; absent for none (the setting at
  // `none`, or an exempt start).
  | { admitted: true; stopAfter?: StopAfter; stopSource?: StopPointSource }
  | {
      admitted: false;
      code: AdmissionRefusal;
      reason: StartHoldReason;
      // Every blocker; empty only for `code_map_invalid` with nothing started beside it.
      waitsFor: StartWaitsFor[];
    };

// Why a release from the stop point is refused (10): the hold as at a start, or the change
// request is not waiting at its stop point, or its release is claimed already, or — asked by the
// Dispatcher — its repository already implements `maxImplementing` change requests.
export type ReleaseRefusal =
  | AdmissionRefusal
  | 'NOT_AT_STOP_POINT'
  | 'ALREADY_RELEASED'
  | 'IMPLEMENTATION_CAP'
  | 'NO_SCORE'
  | 'OVERLAP_DEGREE'
  | 'OVERLAP_COLLISION'
  | 'PREDECESSOR_WAIT'
  | 'PREDECESSOR_ENDED'
  | 'STEPPED_IN';

export type ReleaseAdmission =
  // `heldBy`: a person's release (`command`) let through a hold — what it meets, which the
  // release pauses it for as the Dispatcher's pause, so it waits for that work and a person's
  // Resume runs it beside it anyway. Absent: nothing held it.
  | { admitted: true; reused?: true; heldBy?: StartWaitsFor[] }
  | {
      admitted: false;
      code: ReleaseRefusal;
      // The hold's reason for `OVERLAP_*`; null for the others.
      reason: StartHoldReason | null;
      detail?: { degree: number | null; allowance: number; pairKey: string | null; reason: string };
      waitsFor: StartWaitsFor[];
    };

export interface ReleaseOptions {
  // The exact canonical stop arrival the caller observed before admission.
  arrival: StopArrival;
  // Retry the resource claim for this same arrival; never a claim from an earlier redo.
  resend?: boolean;
  // Who releases it: the claim's `released_by`.
  by: string;
  // A person said release it anyway: a hold warns, and with the switch off lets it go.
  acknowledged: boolean;
  // A person's release: a command. A hold never refuses it; it is admitted with `heldBy`, and
  // the release pauses it for what holds it. The Dispatcher's release never passes it.
  command?: boolean;
  // The Dispatcher's release only: the repository's `dispatcher.maxImplementing`, counted under
  // the lock over the implementing work of the repository (0: no cap). A person's release passes
  // none and is not capped.
  maxImplementing?: number;
}

export interface AdmitOptions {
  // Who starts it: the claim's `started_by`.
  by: string;
  // A person said start it anyway: a hold warns, and with the switch off lets it start.
  acknowledged: boolean;
  // A start no hold applies to (the dev start routes, cr:test); still claimed.
  exempt: boolean;
}

export interface StartAdmission {
  admit(changeRequestId: string, options: AdmitOptions, viewer: Viewer): Promise<Admission>;
  // The release from the stop point into implementation (10), decided and claimed under the same
  // per-customer lock as a start: the hold over implementing work, the candidate's declared and
  // designed areas; admitted, `released_by` / `released_at` are claimed before this returns.
  admitRelease(
    changeRequestId: string,
    options: ReleaseOptions,
    viewer: Viewer,
  ): Promise<ReleaseAdmission>;
  // A person's release let through a hold (`heldBy`) and paused for it: recorded as the
  // Dispatcher's pause (`dispatch.pauses`), waiting for `waitsFor`, so the Dispatcher resumes it
  // once that work lands and the read tools say why it is paused. A person's Resume overrules it.
  recordHeldPause(changeRequestId: string, waitsFor: readonly string[]): Promise<void>;
}

let _impl: StartAdmission | undefined;

export function registerStartAdmission(impl: StartAdmission): void {
  _impl = impl;
}

export function getStartAdmission(): StartAdmission {
  if (!_impl) {
    throw new Error('StartAdmission not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetStartAdmission(): void {
  _impl = undefined;
}
