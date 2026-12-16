import type { ReadinessOutcome } from '../domain/system-status.js';

// A readiness check answers ONE question about whether this system can process
// work, and carries everything needed to act on a failure.
//
// Unlike every other port here this one is a LIST, not a slot: checks are
// collected, and no check knows about any other. A check that has to reach a
// database or a service is an infrastructure adapter registered at the
// composition root — `core` holds the port and the registry and nothing else
// (`core-not-to-infra`).
export interface IReadinessCheck {
  // Stable, so the UI, the logs and a refusal body agree. Never renamed to
  // match prose.
  readonly id: string;
  // What it is, in plain words.
  readonly title: string;
  // Does failing this make the system `down` (new work refused), or only
  // `degraded`? Promote a check to blocking only with a reason written down in
  // `_plans/system-processing-status.md`.
  readonly blocking: boolean;
  // Reports; never fixes, never throws. A throw is caught by the runner and
  // reported as a failure, so a check does not have to be defensive — but a
  // check that swallows its own error can say something useful instead.
  run(): Promise<ReadinessOutcome>;
}

const _checks = new Map<string, IReadinessCheck>();

export function registerReadinessCheck(check: IReadinessCheck): void {
  const existing = _checks.get(check.id);
  if (existing && existing !== check) {
    throw new Error(`Readiness check '${check.id}' is already registered — ids must be unique.`);
  }
  _checks.set(check.id, check);
}

// Registration order, because the report and the banner read top to bottom.
// An empty registry is not an error: it aggregates to `operational`.
export function listReadinessChecks(): IReadinessCheck[] {
  return [..._checks.values()];
}

export function resetReadinessChecks(): void {
  _checks.clear();
}
