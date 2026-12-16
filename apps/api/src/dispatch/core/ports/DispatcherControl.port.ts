// The Dispatcher's pause and resume (_plans/functional-areas/functional-area-hierarchy.md 1.10,
// 5.2): when two running change requests come to overlap without a permission, the later-started
// one is paused, and resumed once the other's merge is seen. Both are the control route's own
// `pause` / `resume` signal, with the same checks in front of it (the change request exists, has
// started and is not closed, its workflow can act) and the same `cr.control_requested` audit fact,
// under the actor it is given (the Dispatcher's, `system:dispatcher`).
//
// In front of those, the running workflow's own word, so the Dispatcher never touches a park:
//   pause  — refused when the run is parked (`blocked`), paused already, closed or still a draft;
//   resume — refused unless the run waits at its pause gate, and never while it is parked: a
//            Resume ends a park's wait as well as a pause, so it would re-run the step that parked.
// A refusal is `{ sent: false }` and nothing is sent; only a failure to send rejects. Which change
// requests the Dispatcher paused (so it resumes only those) is the Dispatcher's own record.
//
// The production adapter is the control service itself
// (`features/change-requests/dispatcher-control.ts`, over `sendControlSignal`).

import type { ActionAuditContext } from '../../../shared/core/domain/action-audit.js';

export type ControlSent =
  | { readonly sent: true }
  // The checks refused it: nothing was sent. `notPaused`: a resume refused because the run is
  // not paused at all (a person resumed it, or the pause never took) — the Dispatcher's record
  // of its pause is over.
  | {
      readonly sent: false;
      readonly refused: string;
      readonly notPaused?: true;
      // What the refusing check said, as it said it (its code, which check, the pair): stored on
      // the Dispatcher's action row (`dispatch.actions.detail`) and logged, never cut to a string.
      readonly detail?: RefusalDetail;
    };

export type RefusalDetail = Readonly<Record<string, unknown>>;

// What a resume would meet now, with nothing sent: null when the run waits at its pause gate and
// nowhere else (a resume would go out); otherwise the refusal `resume` would answer with.
export type ResumeRefusal = { readonly refused: string; readonly notPaused?: true } | null;

// The design step the Dispatcher may redo for a change request waiting at its stop point
// (_plans/mvp-rework/10-cr-orchestration.md): its high-level design (`solution_architect`) or its
// detailed design.
export type DesignRedoStep = 'high_level_design' | 'detailed_design';

export interface ReleaseControlOptions {
  // The repository's `dispatcher.maxImplementing`, checked under the admission lock (0: no cap).
  maxImplementing: number;
  // A change request still waiting whose release the Dispatcher already claimed: the same
  // arrival's release sent again, no new claim.
  resend?: boolean;
}

export interface IDispatcherControl {
  // A refusal by the checks resolves `{ sent: false }`; a failure to send rejects.
  pause(changeRequestId: string, by: string): Promise<ControlSent>;
  // `audit`: an act tool's context (the targeted resume's), carried onto the control fact.
  resume(changeRequestId: string, by: string, audit?: ActionAuditContext): Promise<ControlSent>;
  // The resume's own checks, read only: the targeted resume's "may I?"
  // (`DispatchService.resumeCheck`). A failure to read the run is a refusal, never a rejection.
  resumable(changeRequestId: string): Promise<ResumeRefusal>;
  // The release of a change request waiting at its stop point into implementation (10): the
  // release admission (the hold over implementing work, the cap) and the run's `releaseStop`.
  // A refusal (not waiting, released already, held, over the cap) resolves `{ sent: false }`.
  release(
    changeRequestId: string,
    by: string,
    options: ReleaseControlOptions,
  ): Promise<ControlSent>;
  // The redo of a waiting change request's design (10): the operator redo of that step, with main
  // taken in (`updateBase`) and the note as its instructions. Its refusals resolve `{ sent: false }`.
  redoDesign(
    changeRequestId: string,
    step: DesignRedoStep,
    by: string,
    note: string | null,
  ): Promise<ControlSent>;
}

let _impl: IDispatcherControl | undefined;

export function registerDispatcherControl(impl: IDispatcherControl): void {
  _impl = impl;
}

export function getDispatcherControl(): IDispatcherControl {
  if (!_impl) {
    throw new Error('IDispatcherControl not wired. Call wireApiPorts() first.');
  }
  return _impl;
}

export function resetDispatcherControl(): void {
  _impl = undefined;
}
