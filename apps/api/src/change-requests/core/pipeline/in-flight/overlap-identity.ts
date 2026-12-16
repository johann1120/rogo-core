import type { CrViewBranchHead } from '@rogo/api-schemas';
// A stable identity of accepted design and committed implementation. Both the view and the
// admission read these persisted facts; neither a refresh nor an uncommitted edit changes it.
import { canonicalJson, sha256 } from '../../../../shared/core/domain/content-digest.js';
import type { DesignOutputs } from './areas.js';
import type { OverlapSources } from './overlap-sources.js';

export function overlapIdentityOf(
  changeRequestId: string,
  design: DesignOutputs,
  phases: readonly { commitSha: string | null }[],
  baseSha: string | null,
  current?: {
    branchHead?: CrViewBranchHead | undefined;
    currentRunId?: string | null | undefined;
    generation: number;
    sources?: OverlapSources | null;
  },
): {
  changeRequestId: string;
  designVersion: string;
  headSha: string | null;
  baseSha: string | null;
  sourceVersion: string;
} {
  const phaseHead = phases.findLast((phase) => phase.commitSha !== null)?.commitSha ?? null;
  const branchHead = current?.branchHead;
  const useBranchHead =
    branchHead !== undefined &&
    branchHead.generation === current?.generation &&
    branchHead.runId === (current.currentRunId ?? null) &&
    branchHead.afterPhaseCommitSha === phaseHead;
  return {
    changeRequestId,
    designVersion: sha256(canonicalJson(design)),
    sourceVersion:
      current?.sources === null
        ? 'unavailable'
        : sha256(
            canonicalJson({
              selected: current?.sources?.version ?? 'no-documents',
              generation: current?.generation ?? 0,
              runId: current?.currentRunId ?? null,
            }),
          ),
    headSha: useBranchHead ? branchHead.headSha : (phaseHead ?? baseSha),
    baseSha: useBranchHead ? branchHead.baseSha : baseSha,
  };
}
