// `run.attempts@1` (the "Steps" panel of rogo-admin's retired document-ledger dashboard): never
// fails. One row per attempt (`<activityRecordId>#<n>`), in the order they started: its step,
// status, why it ran, its error, the harness, model and subscription its work finished on, when it
// started, how long it ran and how long its tickets waited on a person.

import { oneLine } from '@rogo/api-schemas/primitives';

import type { AuditCheck } from './audit-check.js';
import { attemptTicketWaitMs, attemptWallMs, finalSession, triggerOf } from './reads.js';

export const runAttempts: AuditCheck = {
  id: 'run.attempts@1',
  title: 'Every attempt, its trigger, its route and its ticket waits',
  severity: 'advisory',
  run(view) {
    const rows = view.attempts.map((attempt) => {
      const session = finalSession(attempt);
      return {
        attemptId: attempt.key,
        activityRecordId: attempt.activityRecordId,
        activityType: attempt.activityType,
        stepKey: attempt.stepKey,
        status: attempt.status,
        trigger: triggerOf(attempt),
        error: attempt.errorMessage === null ? null : oneLine(attempt.errorMessage, 500),
        harness: session?.harness ?? null,
        model: session?.model ?? null,
        subscription: session?.subscription ?? null,
        startedAt: attempt.startedAt,
        durationMs: attemptWallMs(attempt),
        ticketWaitMs: attemptTicketWaitMs(attempt, view.asOf),
      };
    });
    return { status: 'pass', findings: [], metrics: { attempts: rows.length }, rows };
  },
};
