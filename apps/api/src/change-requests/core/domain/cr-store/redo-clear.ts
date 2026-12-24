import type { CrView } from '@rogo/api-schemas';

import { inCurrentRun } from '../run-history-scope.js';

export interface RedoClear {
  readonly prefixes: readonly string[];
  readonly recordIds: readonly string[];
  readonly phaseIds?: readonly string[] | undefined;
}

export interface ClearableAttempt {
  readonly id: string;
  readonly runId: string | null;
  readonly roundId: string | null;
  readonly phaseId: string | null;
  readonly inputStepKey: string | null;
}

function currentRoundIds(view: CrView): Set<string> {
  const run = view.runs?.find((one) => one.id === view.currentRunId);
  return new Set(run?.steps.flatMap((step) => step.rounds.map((round) => round.id)));
}

export function redoClearedAttemptIds(
  prior: CrView,
  next: CrView,
  clear: RedoClear,
  attempts: readonly ClearableAttempt[],
): string[] {
  const named = new Set(clear.recordIds);
  const kept = currentRoundIds(next);
  const removed = new Set([...currentRoundIds(prior)].filter((id) => !kept.has(id)));
  const phases = new Set(clear.prefixes.length > 0 ? clear.phaseIds : []);
  const hasRuns = (prior.runs?.length ?? 0) > 0;
  const current = prior.currentRunId ?? null;
  return attempts
    .filter((attempt) => {
      if (named.has(attempt.id)) return true;
      if (!inCurrentRun(attempt.runId, current, hasRuns)) return false;
      if (attempt.phaseId !== null && phases.has(attempt.phaseId)) return true;
      if (attempt.roundId !== null) return removed.has(attempt.roundId);
      const key = attempt.inputStepKey;
      return key !== null && clear.prefixes.some((prefix) => key.startsWith(`${prefix}--`));
    })
    .map((attempt) => attempt.id);
}
