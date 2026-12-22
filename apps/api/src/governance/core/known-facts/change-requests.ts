// What the known facts read of change requests (`KnownFactsChangeRequests`), from the published
// ports: the CR workflow (`ChangeRequestGateway`) for a change request's repository, number, status
// and its closer's merge, and what landed on the default branch (`BaseMoves`) for a pull request a
// person merged on the host. Nothing here writes.
//
// A holder of a write stands:
//   merged  its closer merged it (`completedFacts.mergeSha`), or a commit on the default branch
//           since it claimed names it as its merge (a pull request merged by a person)
//   ended   it failed or was cancelled — or it is gone
//   open    anything else: still running, or completed with its pull request open

import { getBaseMoves } from '../../../change-requests/core/ports/BaseMoves.port.js';
import { getChangeRequestGateway } from '../../../change-requests/core/ports/ChangeRequestGateway.port.js';
import { Viewer } from '../../../shared/core/domain/access-scope.js';
import type { CrHandoffStanding, KnownFactsChangeRequests } from './service.js';

const ROGO = Viewer.rogo('known facts follow a change request through its run');

export function changeRequestsForKnownFacts(): KnownFactsChangeRequests {
  return {
    async describe(changeRequestId) {
      const [summary] = await getChangeRequestGateway().summaries([changeRequestId], ROGO);
      return summary === undefined
        ? null
        : { repositoryId: summary.repositoryId, crNumber: summary.number };
    },
    async standing(changeRequestId, claimedAt): Promise<CrHandoffStanding> {
      const gateway = getChangeRequestGateway();
      const [summary] = await gateway.summaries([changeRequestId], ROGO);
      if (summary === undefined) return { state: 'ended' };
      if (summary.status === 'failed' || summary.status === 'cancelled') return { state: 'ended' };
      if (summary.status !== 'completed') return { state: 'open' };
      const completed = await gateway.completedFacts([changeRequestId], ROGO);
      const facts = completed.get(changeRequestId);
      if (facts?.mergeSha !== null && facts?.mergeSha !== undefined) {
        return { state: 'merged', sha: facts.mergeSha };
      }
      if (claimedAt === null) return { state: 'open' };
      const landed = await getBaseMoves().since(summary.repositoryId, { at: claimedAt });
      if ('unknown' in landed) return { state: 'open' };
      const merge = landed.commits.find((commit) => commit.changeRequestId === changeRequestId);
      return merge === undefined ? { state: 'open' } : { state: 'merged', sha: merge.sha };
    },
  };
}
