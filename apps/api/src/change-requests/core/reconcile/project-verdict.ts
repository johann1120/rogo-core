// The read-model projection of a delivered verdict (git-derived done-ness):
// the verdict keys the UI and the history composer read, written onto the
// activity record by the RECONCILER only — no route or session writes them
// any more. The announce step's `waiting` placeholder is overwritten here.
//
// Best-effort by design: the verdict is durable in git and on the ticket row.
// A read-model write must never turn a successful reconcile into a failure;
// the next pass rebuilds it from the branch anyway.

import type { TicketOutcome } from '../../../agent-execution/core/domain/interactive-ticket.js';
import { getLogger } from '../../../logger.js';
import type { HumanVerdictOutput } from '../domain/activity-output.js';
import { getArtifactPersister } from '../ports/ArtifactPersister.port.js';

const VERB: Record<TicketOutcome, string> = {
  approved: 'Approved',
  rejected: 'Rejected',
  completed: 'Completed',
  abandoned: 'Abandoned',
  answered: 'Answered',
};

// One line the generic history composer and the CR view can both render.
export function verdictSummary(
  activityType: string,
  outcome: TicketOutcome,
  comments: string | null | undefined,
): string {
  const note = comments?.trim();
  // eslint-disable-next-line security/detect-object-injection -- TicketOutcome union key into a literal map
  const verb = VERB[outcome];
  return note === undefined || note === ''
    ? `${verb} ${activityType}`
    : `${verb} ${activityType} — ${note}`;
}

export async function recordVerdictOnActivity(args: {
  activityRecordId: string;
  ticketId: string;
  activityType: string;
  outcome: TicketOutcome;
  comments: string | null;
  resolvedAt: Date | null;
  resolvedByUserId: string | null;
  // Leave `shape` and `summary` alone — the caller has already written a
  // richer output for this record (a finalized structured contract) and this
  // write only adds the verdict keys beside it. Without this, the merge would
  // stamp `human_verdict` over `structured` and hide the payload from every
  // design-stage consumer.
  keepShape?: boolean;
}): Promise<void> {
  const verdictKeys = {
    ticketId: args.ticketId,
    outcome: args.outcome,
    comments: args.comments,
    resolvedAt: (args.resolvedAt ?? new Date()).toISOString(),
    resolvedByUserId: args.resolvedByUserId,
  };
  const output: HumanVerdictOutput | typeof verdictKeys =
    args.keepShape === true
      ? verdictKeys
      : ({
          shape: 'human_verdict',
          summary: verdictSummary(args.activityType, args.outcome, args.comments),
          ...verdictKeys,
        } satisfies HumanVerdictOutput);
  try {
    await getArtifactPersister().mergeOutputData(
      args.activityRecordId,
      output as unknown as Record<string, unknown>,
    );
  } catch (error) {
    getLogger().warn(
      { activityRecordId: args.activityRecordId, ticketId: args.ticketId, error },
      'interactive_ticket.resolve.output_write_failed',
    );
  }
}
