// Whether a headless intake's run is live (_plans/intake-reruns-and-ask-about-intake.md, 2.1): its
// workflow `cr-intake-<id>`, asked by the infrastructure (`TemporalIntakeRunState`). How the last
// run ended is not asked here — a failed analyst run completes its workflow normally, so the intake
// row (`status`, `failureReason`) says it (`run-state.ts`).
//
// - `queued`: open, its activity waiting for a worker;
// - `running`: open, its activity picked up and beating;
// - `unresponsive`: open, but no worker picked it up in time, or it stopped beating;
// - `closed`: no open workflow (never started, or ended);
// - `unavailable`: Temporal did not answer.

export type IntakeRunLiveness = 'queued' | 'running' | 'unresponsive' | 'closed' | 'unavailable';

export interface IntakeRunState {
  liveness(intakeId: string): Promise<IntakeRunLiveness>;
  // Ends an open run that is `unresponsive`, so a new one can start: a launch never replaces an
  // open one (the launcher swallows `AlreadyStarted`). Nothing open: a no-op.
  stop(intakeId: string, reason: string): Promise<void>;
}

let _impl: IntakeRunState | undefined;

export function registerIntakeRunState(impl: IntakeRunState): void {
  _impl = impl;
}

// None registered (a spec, a process with no Temporal): every run reads `unavailable`.
export function getIntakeRunState(): IntakeRunState {
  return _impl ?? UNAVAILABLE;
}

export function resetIntakeRunState(): void {
  _impl = undefined;
}

const UNAVAILABLE: IntakeRunState = {
  liveness: () => Promise.resolve('unavailable'),
  stop: () => Promise.resolve(),
};
