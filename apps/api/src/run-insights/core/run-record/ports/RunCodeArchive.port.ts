// The run's code (_plans/cr-retro/run-analysis-service.md, 4.2): bundles of the commits a CR
// made, from the repository's bare clone, so its code outlives a deleted branch or a redo.

export interface BundleRange {
  // The commit the attempt started from; null bundles everything not excluded.
  from: string | null;
  to: string;
  // Branches whose commits are left out (the CR's target branch), when they exist.
  exclude: string[];
}

export interface RunCodeArchive {
  // A git bundle of `to` minus `from` minus `exclude`, or `empty` when the range holds no
  // commit (a review, a look-only step). Throws when `to` is not in the clone.
  bundle(repositoryId: string, range: BundleRange): Promise<Uint8Array | 'empty'>;
  // The redo heads kept for a CR, `refs/rogo/redo/cr-<n>/*`.
  redoHeads(repositoryId: string, crNumber: number): Promise<{ ref: string; sha: string }[]>;
  // A file at a commit; null when it is not there.
  readFile(repositoryId: string, sha: string, relPath: string): Promise<string | null>;
}
