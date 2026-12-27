import { isPinnedPath, type ReviewFiles } from './review-repositories.js';
import type { RunReads } from './run-reads-port.js';

export interface WorkingReadsSource {
  readonly git: Pick<RunReads['git'], 'readWorking'>;
  readonly reviewFiles?: RunReads['reviewFiles'];
  readonly siblings: RunReads['siblings'];
}

export function workingReadsOf(
  contract: { readonly readsSiblings?: true; readonly stepTools?: readonly string[] },
  reads: WorkingReadsSource,
  listWorking: () => Promise<readonly string[]>,
): ReviewFiles {
  const own = (path: string) => reads.git.readWorking(path);
  const working = { readWorking: own, listWorking };
  if (contract.stepTools?.includes('run_experiment') && reads.reviewFiles)
    return reads.reviewFiles(working);
  if (contract.readsSiblings !== true) return working;
  return {
    readWorking: async (path) =>
      isPinnedPath(path) ? await reads.siblings.read(path) : await own(path),
    listWorking: async () => [...(await listWorking()), ...(await reads.siblings.list())],
  };
}
