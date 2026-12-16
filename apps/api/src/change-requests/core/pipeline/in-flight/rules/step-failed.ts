// Rule 7: any other park — a step that failed, a gate step that failed
// without running out of cycles included. Resume re-runs it.
//
// The failed attempt is named with its typed classification
// (_plans/change-request-agent-interface.md 3.2): the step's last record that
// carries a failure — an error message, or a class (a delivery that failed
// after the record closed keeps the agent's status and message, and says why
// in its class).

import type { Rule } from './rule.js';

// The failed attempt is the park's own (_plans/next-actions.md 4.3): the last of the canonical
// park's records the step holds; with none of them there, the step's last record that carries a
// failure.
export const stepFailed: Rule = ({ cr, park, step }) => {
  if (cr.status !== 'blocked' || cr.tickets.length > 0) return null;
  const parked = cr.projection?.state.park?.recordIds ?? [];
  const own = parked
    .toReversed()
    .map((id) => step.records.find((r) => r.record.id === id)?.record)
    .find((record) => record !== undefined);
  const failed =
    own ??
    step.records.findLast(
      (r) => r.record.errorMessage !== null || (r.record.failureClass ?? null) !== null,
    )?.record;
  return {
    state: 'stuck',
    attention: {
      kind: 'step_failed',
      reason: park?.reason ?? failed?.errorMessage ?? null,
      failedRecord:
        failed === undefined
          ? null
          : {
              id: failed.id,
              attemptNumber: failed.attemptNumber ?? 1,
              failureClass: failed.failureClass ?? null,
            },
    },
    since: park?.at ?? failed?.completedAt ?? cr.startedAt ?? cr.createdAt,
  };
};
