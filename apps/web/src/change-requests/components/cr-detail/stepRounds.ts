// A step's rounds as its card shows them — one rule for the card's Round tabs and the rail's ×N,
// so the two never disagree (activity-view-rework 3.3).

import {
  runTreeReader,
  type StepRoundRecords,
  shownWorkflowStep,
} from '@/change-requests/lib/runTree';
import type { CrSnapshot } from '@/change-requests/lib/snapshotTypes';

/**
 * The run a step card reads: the run named, else the run shown (the one that shipped, else the
 * current); null without a run tree (the reader's fallback then answers for the current scope).
 */
function cardRunId(snapshot: CrSnapshot, runId?: string | null): string | null {
  return runId ?? runTreeReader(snapshot).shownRun()?.run.id ?? null;
}

/**
 * The rounds the step held a seat in, in the run read (`cardRunId`) — a round tab each when there
 * is more than one. The step is the one the node names (else the one that ran the type last), and
 * a round counts when it holds a record of the type: a gate's reviewer row counts the rounds that
 * reviewer held a seat in. Without a tree, the reader's fallback groups the records by gate cycle.
 * Each round's `number` is its place in the list, so a tab's label and its body name one round.
 */
export function roundsOfStep(
  snapshot: CrSnapshot,
  activityType: string,
  phaseId: string | null | undefined,
  nodeId: string | null | undefined,
  runId?: string | null,
): readonly StepRoundRecords[] {
  if (phaseId === undefined) return [];
  const tree = runTreeReader(snapshot);
  const step = shownWorkflowStep(snapshot, { activityType, phaseId, nodeId }, tree);
  if (step === null) return [];
  // Numbered by their place in what the card shows (1..M): a round of the step the type held no
  // seat in is no tab, so its stored number would leave a gap the tab and the body disagree on.
  return tree
    .step(step, phaseId, cardRunId(snapshot, runId))
    .rounds.filter((round) => round.records.some((s) => s.record.activityType === activityType))
    .map((round, i) => (round.number === i + 1 ? round : { ...round, number: i + 1 }));
}
