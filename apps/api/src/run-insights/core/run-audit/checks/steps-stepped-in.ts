// `steps.stepped_in@1` (`audit@8`, _plans/mvp-rework/04-join-any-session.md, "Audit and run
// audit"): information only — it never fails and files no finding. One row per step-in on the CR,
// in the order they were asked: the run stepped into and its activity, the mode (steer or copy),
// who, how it ended, how long the run took to stop, how long the person talked with the stopped
// run before carrying it on (or before it ended), whether it was carried on, and whether the
// carried-on run resumed the session or started fresh — and that attempt.

import type { AuditCheck } from './audit-check.js';
import { type Row, textOf } from './reads.js';

// Milliseconds between two ISO moments a row holds; null when either is absent or unreadable.
function between(from: string | null, to: string | null): number | null {
  if (from === null || to === null) return null;
  const ms = Date.parse(to) - Date.parse(from);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

// `<stepId>--<activityType>/cycle-<n>` → the activity type.
function activityTypeOf(stepKey: string | null): string | null {
  if (stepKey === null) return null;
  const step = stepKey.split('/cycle-')[0] ?? '';
  const cut = step.lastIndexOf('--');
  return cut === -1 ? null : step.slice(cut + 2) || null;
}

function boolOf(row: Row, key: string): boolean | null {
  const value = new Map(Object.entries(row)).get(key);
  return typeof value === 'boolean' ? value : null;
}

function intOf(row: Row, key: string): number | null {
  const value = new Map(Object.entries(row)).get(key);
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null;
}

export const stepsSteppedIn: AuditCheck = {
  id: 'steps.stepped_in@1',
  title: 'Every step-in: who, on which run, how long it took to stop, and whether it carried on',
  severity: 'advisory',
  run(view) {
    const rows = view.stepIns.flatMap((row) => {
      const stepInId = textOf(row, 'id');
      const activityRecordId = textOf(row, 'activityRecordId');
      const mode = textOf(row, 'mode');
      if (stepInId === null || activityRecordId === null || mode === null) return [];
      const stoppedAt = textOf(row, 'stoppedAt');
      const carriedOnAt = textOf(row, 'carriedOnAt');
      return [
        {
          stepInId,
          activityRecordId,
          activityType: activityTypeOf(textOf(row, 'stepKey')),
          phaseId: textOf(row, 'phaseId'),
          mode,
          by: textOf(row, 'requestedBy'),
          outcome: textOf(row, 'outcome'),
          requestedAt: textOf(row, 'requestedAt'),
          stopWaitMs: intOf(row, 'stopWaitMs'),
          // A steer's talk: from the stop to the carry-on, or to its end when it never carried on.
          chatMs:
            mode === 'steer' ? between(stoppedAt, carriedOnAt ?? textOf(row, 'endedAt')) : null,
          carriedOn: carriedOnAt !== null,
          resumed: boolOf(row, 'carryOnResumed'),
          carryOnRecordId: textOf(row, 'carryOnRecordId'),
        },
      ];
    });
    return {
      status: rows.length === 0 ? 'not_applicable' : 'pass',
      findings: [],
      metrics: {
        stepIns: rows.length,
        carriedOn: rows.filter((r) => r.carriedOn).length,
        copies: rows.filter((r) => r.mode === 'copy').length,
      },
      rows,
    };
  },
};
