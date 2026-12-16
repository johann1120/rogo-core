// A repository clone's commit log (_plans/tech-debt-from-retros/top-improvements-tool.md, 2.4):
// the commits after one SHA up to another (the clone's HEAD by default), optionally only those
// touching some paths — what tells a finding that stopped from one that did not. Read-only; its
// own small port, so `RunCheckouts` and its fakes are untouched (SOLID I).

export interface RepositoryCommit {
  sha: string;
  // The commit's committer date.
  at: Date;
  subject: string;
  // The paths it changed.
  paths: string[];
}

export interface RepositoryLogRange {
  // Exclusive: the commits after it. Absent: from the first commit.
  fromSha?: string;
  // Inclusive. Absent: the clone's HEAD.
  toSha?: string;
  // Only commits that touch one of these paths (a folder takes what is under it).
  paths?: readonly string[];
  limit: number;
}

export interface RepositoryLog {
  // Newest first, at most `limit`. Null when the clone lacks either SHA, or the repository has
  // no clone: "could not look", never "nothing changed".
  log(repositoryId: string, range: RepositoryLogRange): Promise<RepositoryCommit[] | null>;
}
