// A landed commit's changes from git (model-step-tools 10.4): its first parent, then the committed
// evidence between the two from the bare clone (`treeEvidence`) — the same read the conflict
// resources make for a change request's own changes. Kept per commit: a commit never changes.

import { errorMessage } from '@rogo/api-schemas/primitives';
import { getLogger } from '../../../logger.js';
import type { IGitService } from '../../../shared/core/ports/GitService.port.js';
import type { ILandedChanges, LandedChange } from '../../core/ports/LandedChanges.port.js';

const CACHE_MAX = 200;

export class GitLandedChanges implements ILandedChanges {
  private readonly cache = new Map<string, LandedChange>();

  constructor(private readonly git: Pick<IGitService, 'commitParent' | 'treeEvidence'>) {}

  async of(repositoryId: string, sha: string, signal?: AbortSignal): Promise<LandedChange | null> {
    const key = `${repositoryId}:${sha}`;
    const kept = this.cache.get(key);
    if (kept !== undefined) return kept;
    try {
      const parent = await this.git.commitParent(repositoryId, sha);
      if (parent === null) return null;
      const tree = await this.git.treeEvidence(
        repositoryId,
        parent,
        sha,
        signal === undefined ? undefined : { signal },
      );
      const change: LandedChange = {
        parent,
        files: tree.changes.map((one) => one.path),
        diff: tree.diff,
      };
      if (this.cache.size >= CACHE_MAX) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, change);
      return change;
    } catch (error) {
      signal?.throwIfAborted();
      getLogger().warn(
        { repositoryId, sha, err: error, detail: errorMessage(error) },
        'impact.landed_changes.unread',
      );
      return null;
    }
  }
}
