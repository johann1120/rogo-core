// Reads the persisted output of an EARLIER activity in the same change
// request — the only cross-activity data channel (design-stage machinery §3,
// req §5b). Activities never import each other; data crosses boundaries as
// `outputData`, fetched through this port by the context gatherer.
//
// Narrow on purpose (I): one lookup, no record, no metadata. The gatherer
// already composes exclusively through ports.

export interface IPriorOutputReader {
  // Latest successful ActivityRecord for (changeRequestId, activityType),
  // ordered by completedAt desc. `null` when there is none. A panel member's
  // record (`inputData.panel.role === 'member'`) is never read: its
  // consolidator's is the type's output (_plans/review-panels.md, 3.6).
  latestOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null>;
  // The same "latest successful record", once per implementation phase of the change request
  // (design-review-convergence 7.6): every phase of the current generation (not superseded by a
  // redo) that has one, in phase-number order. A CR-level record (no phase) is not read, nor is a
  // panel member's. For the activity that reads a phase-scoped producer across the whole CR —
  // the final reviewer, which attests every developer phase's obligation list.
  latestOutputsPerPhase(changeRequestId: string, activityType: string): Promise<PhaseOutput[]>;
  // The latest successful record of the type run at change-request scope (no phase) — a
  // final-review fix (final-review-sends-fixes-to-developer 2.4). `null` when there is none. A
  // panel member's record is never read.
  latestCrLevelOutput(
    changeRequestId: string,
    activityType: string,
  ): Promise<Record<string, unknown> | null>;
}

export interface PhaseOutput {
  phaseId: string;
  phaseNumber: number;
  // The record the output is of (plan-review-on-the-shared-doer-reviewer-base 5.5): the phase's
  // delivery by its exact id, as a reader that holds an aggregate's ids compares it.
  recordId: string;
  output: Record<string, unknown>;
}

let _impl: IPriorOutputReader | undefined;

export function registerPriorOutputReader(impl: IPriorOutputReader): void {
  _impl = impl;
}

export function getPriorOutputReader(): IPriorOutputReader {
  if (!_impl) {
    throw new Error('IPriorOutputReader not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetPriorOutputReader(): void {
  _impl = undefined;
}
