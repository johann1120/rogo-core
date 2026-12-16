import { getLogger } from '../../../logger.js';
import type { IGitService } from '../ports/GitService.port.js';

export type Ancestry = 'ancestor' | 'not_ancestor' | 'unavailable';

export type AncestryGit = Pick<IGitService, 'mergeBase'> &
  Partial<Pick<IGitService, 'commitParents'>>;

export function holdsCommit(
  git: Pick<IGitService, 'commitParents'>,
  repositoryId: string,
  sha: string,
): Promise<boolean> {
  return git.commitParents(repositoryId, sha).then(
    (parents) => parents !== null,
    (error: unknown) => {
      getLogger().warn({ err: error, repositoryId, sha }, 'commit_ancestry.commit_unread');
      return false;
    },
  );
}

function baseOf(
  git: AncestryGit,
  repositoryId: string,
  a: string,
  b: string,
): Promise<{ base: string | null } | null> {
  return git.mergeBase(repositoryId, a, b).then(
    (base) => ({ base }),
    (error: unknown) => {
      getLogger().warn({ err: error, repositoryId, a, b }, 'commit_ancestry.compare_failed');
      return null;
    },
  );
}

export async function commitAncestry(
  git: AncestryGit,
  repositoryId: string,
  ancestor: string,
  descendant: string,
): Promise<Ancestry> {
  if (ancestor === descendant) return 'ancestor';
  const found = await baseOf(git, repositoryId, ancestor, descendant);
  if (found === null) return 'unavailable';
  if (found.base === ancestor) return 'ancestor';
  if (found.base !== null) return 'not_ancestor';
  const parents = git.commitParents?.bind(git);
  if (parents === undefined) return 'unavailable';
  const held = await Promise.all(
    [ancestor, descendant].map((sha) => holdsCommit({ commitParents: parents }, repositoryId, sha)),
  );
  return held.every(Boolean) ? 'not_ancestor' : 'unavailable';
}
