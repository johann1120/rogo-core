// The stop point (_plans/mvp-rework/10-cr-orchestration.md): where a change request started with
// `dispatcher.stopAfter` waits for its release into implementation, and how its row records it.

import type { CrViewStop, StopPointSource } from '@rogo/api-schemas';

// What a stop point may follow. An enum so `plan` can be added later without a workflow change.
// `detailed_design` is the last design review: where the triage's depth skips the detailed design
// (a `minimal` triage, design-levels-adoption 9.1) the run stops after the high-level design's
// review instead (`stopIndexOf` counts the skipped rows as passed).
export type StopAfter = 'solution_architect' | 'detailed_design' | 'release_planner';

// The setting's value: a stop, or none.
export type StopAfterSetting = StopAfter | 'none';

// What the run tells the row (`recordStopPoint`): it arrived at its stop (`stopped_at` set, any
// earlier release cleared), it left it (`stopped_at` cleared), or it reached or passed its stop
// with no wait (a seeded slice past it): the release is recorded as `system:no-stop`, so its row
// reads implementing.
export type StopPointAt = 'arrived' | 'left' | 'passed';

// Who a run that passed its stop with no wait was released by.
export const NO_STOP_RELEASE = 'system:no-stop';

// The stop as a change request's row has it; null fields when not set.
export interface StopPointRow {
  source?: StopPointSource;
  predecessorsOverridden?: true;
  stopAfter: string | null;
  stoppedAt: Date | null;
  releasedBy: string | null;
  releasedAt: Date | null;
}

// A stop the row can carry: the setting's `none` is no stop.
export function stopOf(value: string | null | undefined): StopAfter | null {
  return value === 'solution_architect' ||
    value === 'detailed_design' ||
    value === 'release_planner'
    ? value
    : null;
}

// The setting's value as the admission and the Dispatcher read it: an unknown one is no stop.
export function stopSettingOf(value: string): StopAfterSetting {
  return stopOf(value) ?? 'none';
}

// The stop as the change request's facts carry it (one-cr-store 7.6) — the one reading of it: the
// parameter its start set once in the CR store (`control.stop.after`), held from the start on, so a
// run on its way to its stop designs; the arrival the run itself recorded (`stopReached`); the
// release as the row keeps it. A run that went past its stop with no wait has none.
export function stopFactsOf(
  stop: CrViewStop | undefined,
  release: { releasedBy: string | null; releasedAt: Date | null },
): StopPointRow {
  const after = stop === undefined || stop.state === 'passed' ? null : stopOf(stop.after);
  return {
    stopAfter: after,
    source: stop?.source ?? { kind: 'unknown' },
    ...(stop?.predecessorsOverridden === true && { predecessorsOverridden: true }),
    stoppedAt:
      stop?.state === 'arrived' && stop.arrivedAt !== null ? new Date(stop.arrivedAt) : null,
    releasedBy: release.releasedBy,
    releasedAt: release.releasedAt,
  };
}

// A retry of the same selected stop preserves who selected it and when. The caller
// may have a new actor, clock or policy value; none reconstructs an old selection.
// Legacy selections deliberately retain unknown provenance without a new write.
export function stopSelectionOf(
  saved: CrViewStop | undefined,
  after: StopAfter | null,
  selectSource: () => StopPointSource,
): { source: StopPointSource; unchanged: boolean } {
  if (saved?.after === after) {
    return { source: saved.source ?? { kind: 'unknown' }, unchanged: true };
  }
  return { source: selectSource(), unchanged: false };
}
