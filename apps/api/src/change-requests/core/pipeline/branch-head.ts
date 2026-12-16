import { branchHeadOwnerOf } from '../domain/branch-head.js';
import { getCrStore, type ICrStore } from '../ports/CrStore.port.js';
import { writeDecided } from '../run-history/cr-store-write.js';

// Called after an early update or a person's conflict resolution merges the branch. Writing
// this before base_sha means every scored snapshot has a matching code head and base together.
export async function recordBranchHead(
  crId: string,
  head: { headSha: string; baseSha: string },
  store: ICrStore = getCrStore(),
): Promise<void> {
  await writeDecided(store, crId, (read) => {
    const owner = branchHeadOwnerOf(read.view, read.generation);
    const prior = read.view.branchHead;
    if (
      prior?.headSha === head.headSha &&
      prior.baseSha === head.baseSha &&
      prior.generation === owner.generation &&
      prior.runId === owner.runId &&
      prior.afterPhaseCommitSha === owner.afterPhaseCommitSha
    )
      return null;
    return {
      change: {
        kind: 'branchHeadRecorded',
        head: { ...head, ...owner, at: new Date().toISOString() },
      },
      opId: `branch-head:g${String(owner.generation)}:${owner.runId ?? 'none'}:${owner.afterPhaseCommitSha ?? 'none'}:${head.headSha}:${head.baseSha}`,
    };
  });
}
