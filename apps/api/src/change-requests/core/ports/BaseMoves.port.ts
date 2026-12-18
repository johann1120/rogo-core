// What landed on a repository's default branch since a commit or a time
// (_plans/initiatives-and-epics/detailed-design-stage4.md, 7b "What landed
// since"). Published by the CR workflow; the Dispatcher reads it to say a
// change request is out of date (7c) and the inputs check fetches through it
// (8). Implemented over the bare clone the functional area store reads,
// `infrastructure/git/GitBaseMoves.ts`; no second clone.
//
// Landed is read from git, not only from Rogo (decision 7): a person's direct
// push to the default branch counts as surely as a merged change request.

export interface LandedCommit {
  sha: string;
  // Its committer time, ISO.
  at: string;
  subject: string;
  author: { name: string; email: string };
  // The Rogo change request whose merge this is: as its closer recorded it,
  // or — a pull request a person merged on the host — by the pull request its
  // subject names or the CR branch its second parent heads
  // (_plans/functional-areas/functional-area-hierarchy.md, Phase 5). Null for
  // any other commit.
  changeRequestId: string | null;
  // Its files against its first parent, placed with TODAY's code map, in the
  // order a functional area was first met. A file counts under every
  // functional area it belongs to: the counts may sum above the file count.
  functionalAreas: { functionalAreaId: string; files: number }[];
  // Files no functional area claims.
  unclaimed: number;
  paths: LandedPath[];
}

export interface LandedPath {
  path: string;
  added: number;
  removed: number;
}

export type BaseMovesSince = ({ sha: string } | { at: string }) & { until?: string };

export type BaseMovesResult =
  | {
      // The default branch head it read to.
      head: string;
      // First-parent only, oldest first.
      commits: LandedCommit[];
    }
  // `no_such_commit`: the commit is not on the default branch (history
  // rewritten); the basis is unknown, never guessed. `no_checkout`: the
  // repository or its clone cannot be read.
  | { unknown: 'no_such_commit' | 'no_checkout' };

export interface BaseMoves {
  // The default branch's first-parent history after a commit, or after the
  // commit that was its head at a time, each commit's files placed with
  // today's code map. Reads what the clone last fetched.
  since(repositoryId: string, since: BaseMovesSince): Promise<BaseMovesResult>;
  // Fetch one repository now, within a deadline. Past it, returns: the fetch
  // goes on, and until it lands the last one is what `since` reads.
  refresh(repositoryId: string, deadlineMs: number): Promise<void>;
  // When `refresh` last fetched the repository, ISO; null before the first.
  // The sweep fetches what is older than its interval; the inputs check shows it.
  fetchedAt(repositoryId: string): string | null;
}

let _impl: BaseMoves | undefined;

export function registerBaseMoves(impl: BaseMoves): void {
  _impl = impl;
}

export function getBaseMoves(): BaseMoves {
  if (!_impl) {
    throw new Error('BaseMoves not wired. Call wireInfrastructurePorts() first.');
  }
  return _impl;
}

export function resetBaseMoves(): void {
  _impl = undefined;
}
