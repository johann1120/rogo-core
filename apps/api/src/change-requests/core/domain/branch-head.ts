import type { CrView } from '@rogo/api-schemas';
import { inCurrentRun } from './run-history-scope.js';

// A merge receipt is current only while no later phase commit, run or generation replaced it.
export function branchHeadOwnerOf(view: CrView, generation: number) {
  const runId = view.currentRunId ?? null;
  const phases = (view.phases ?? [])
    .filter(
      (phase) =>
        phase.supersededAt === null &&
        inCurrentRun(phase.runId, runId, (view.runs ?? []).length > 0),
    )
    .toSorted((a, b) => a.phaseNumber - b.phaseNumber);
  return {
    runId,
    generation,
    afterPhaseCommitSha: phases.findLast((phase) => phase.commitSha !== null)?.commitSha ?? null,
  };
}
