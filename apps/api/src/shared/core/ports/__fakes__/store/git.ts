// Fake worktrees, commits and merges — what `FakeGitService` keeps.
// `api-test-kit`.

// One entry per active worktree. Backs FakeGitService.
export interface FakeWorktree {
  // The branch this tree is checked out on. null for an ad-hoc worktree (a
  // fixture's arbitrary path that nothing created through createWorktree):
  // it has no branch, so branch reads (`headSha`) never find it by name.
  branch: string | null;
  baseBranch: string;
  // relPath → file content
  files: Map<string, string>;
  // relPaths already committed — lets commitAll model clean vs dirty trees.
  committedPaths: Set<string>;
  // Content as of the LAST commit for each committed path — real git's dirty
  // check is "does the working copy differ from the last commit", not "was
  // this path ever committed": a path committed once, edited again, must be
  // dirty again (a reject → fix → recommit cycle recommits the same
  // `result.json`, and a fake that only tracks "ever committed" makes that
  // second commit silently a no-op, hiding real reconciler bugs from tests).
  committedContent: Map<string, string>;
  // sha of the latest commit on this worktree's branch, or null when none.
  headSha: string | null;
  // Every commit made through commitAll, oldest first — what a spec asserts
  // when it cares about author / scope / message.
  commits: FakeCommit[];
  // The tip of origin's base branch this tree contains: the one it was cut
  // from, or the last one merged into it (`FakeGitService.origin`).
  originBase?: string;
}

export interface FakeCommit {
  sha: string;
  message: string;
  author: { name: string; email: string };
  // The repo-relative paths that went into this commit.
  paths: string[];
  // A merge commit's parents, first parent first; absent on an ordinary one.
  parents?: string[];
}

// Recorded by FakeGitService.squashMerge so specs can assert merges happened, and with what message.
export interface FakeMerge {
  repoId: string;
  sourceBranch: string;
  targetBranch: string;
  sha: string;
  message: string;
}

export function worktreeKey(repoId: string, crId: string): string {
  return `${repoId}/${crId}`;
}
