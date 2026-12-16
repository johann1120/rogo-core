// What one landed commit changed (model-step-tools 10.4): its files and its diff against its first
// parent, read from the bare clone the Dispatcher's facts already read. What the change-impact
// judge's `landed_overlap` and `landed_diff` answer from. A port because it is git; the adapter is
// `infrastructure/git/GitLandedChanges.ts`.

export interface LandedChange {
  // Its first parent; null for a root commit.
  readonly parent: string | null;
  // The paths it changed, in git's order (`--no-renames`).
  readonly files: readonly string[];
  // The whole unified diff, the files' sections in the same order.
  readonly diff: string;
}

export interface ILandedChanges {
  // Null when the clone does not have the commit, or it cannot be read.
  of(repositoryId: string, sha: string, signal?: AbortSignal): Promise<LandedChange | null>;
}
