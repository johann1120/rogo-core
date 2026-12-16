// Rule 9: a step was scheduled and no worker started it. Measured from the
// current attempt's `scheduledAt`, so a retry's backoff is not counted as
// waiting for a worker.

import { isRunning, type Rule } from './rule.js';

export const notPickedUp: Rule = ({ cr, health, now, thresholds }) => {
  if (!isRunning(cr.status) || cr.records.some((r) => r.status === 'in_progress')) return null;
  const pending = health?.pending ?? null;
  if (pending?.state !== 'scheduled') return null;
  const scheduledAt = new Date(pending.scheduledAt);
  const waitingForMs = now.getTime() - scheduledAt.getTime();
  if (Number.isNaN(waitingForMs) || waitingForMs < thresholds.notPickedUpAfterMs) return null;
  return {
    state: 'stuck',
    attention: { kind: 'not_picked_up', waitingForMs },
    since: scheduledAt,
  };
};
