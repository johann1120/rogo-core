// When a captured agent turn expires (G7 retention; run-analysis-service 4.6): the rule
// `PrismaAgentTraceRepository.deleteOlderThan` runs as SQL and its fake runs here, so the two say
// the same. A turn younger than the cutoff is kept. An older one goes when no attempt owns it (a
// feature's run outside a change request), when the Run Recorder has captured its attempt for
// good, when its attempt is not of a change request the recorder records, or once it is a hold
// past the cutoff whatever else holds — a change request's turn awaiting its capture is kept until
// then.

// How long past the retention a turn not yet captured is kept for the Run Recorder before it goes
// anyway.
export const TURN_HOLD_MS = 30 * 86_400_000;

export interface AgentTurnRetentionFacts {
  readonly createdAt: Date;
  // The attempt the turn is on; null for a feature's run.
  readonly activityRecordId: string | null;
  // Its attempt's capture is final (`run_insights.attempt_captures.state = 'final'`).
  readonly captured: boolean;
  // Its attempt is of a change request started since the recorder began recording.
  readonly recorded: boolean;
}

export function agentTurnExpires(turn: AgentTurnRetentionFacts, before: Date): boolean {
  if (turn.createdAt >= before) return false;
  if (turn.activityRecordId === null) return true;
  if (turn.createdAt.getTime() < before.getTime() - TURN_HOLD_MS) return true;
  return turn.captured || !turn.recorded;
}
