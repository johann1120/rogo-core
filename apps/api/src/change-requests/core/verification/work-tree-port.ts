// The worktree's tree as the engine reads it for a readiness answer (model-step-tools 3.4): what
// the work was when a submit was accepted, so an answer to the ready-for-review turn is taken in
// place of a whole resubmit only while the work is still that tree. Rogo's own records (the CR
// docs folder, whole) are left out, as the check fingerprint leaves them
// (`deliveryArtifactPaths`). Handed to the engine as a port (`createEngine({ ...workTreePorts() })`);
// the engine reaches no registry.

import { getGitService } from '../../../shared/core/ports/GitService.port.js';
import { deliveryArtifactPaths } from '../domain/check-fingerprint.js';

export interface WorkTreeReader {
  // The tree id of the worktree now, Rogo's records left out; null when it cannot be read.
  treeOf(worktreePath: string, crDocsDir: string): Promise<string | null>;
}

/** `{ workTree }` for `createEngine({...})`: the git service's snapshot of the working tree. */
export function workTreePorts(): { workTree: WorkTreeReader } {
  return {
    workTree: {
      treeOf: async (worktreePath, crDocsDir) => {
        try {
          return await getGitService().snapshotWorkingTree(worktreePath, {
            exclude: deliveryArtifactPaths(worktreePath, crDocsDir),
          });
        } catch {
          // silent-catch-ok: an unreadable tree is "no tree" — a readiness answer then needs a whole resubmit
          return null;
        }
      },
    },
  };
}
