// Reading the files a harness reported for a session (`agent_sessions.transcript_files`): a file,
// or every file under a folder, from the harness's own state on disk. The one reader of them is the
// CR store's transcript copy (_plans/one-cr-store.md 7.3, `change-requests/core/transcripts/`),
// when the run ends or the sweep finds an ended attempt not yet copied; after that Rogo reads the
// copy. The harness keeps its files: an answer or a step-in resumes its session from them.

export interface HarnessFile {
  // Absolute.
  readonly path: string;
  // Relative to the path asked for (the file's own name for a file).
  readonly relative: string;
  readonly content: Uint8Array;
}

// A file over the size cap: named with its size, its bytes left out (never truncated).
export interface HarnessFileTooLarge {
  readonly path: string;
  readonly relative: string;
  readonly bytes: number;
}

export type HarnessFilesRead =
  | {
      readonly found: true;
      readonly files: readonly HarnessFile[];
      readonly tooLarge: readonly HarnessFileTooLarge[];
    }
  | { readonly found: false };

export interface HarnessTranscriptFiles {
  // A file, or every file under a folder. Absent only when it is not there; a permission error
  // throws.
  read(path: string): Promise<HarnessFilesRead>;
}
