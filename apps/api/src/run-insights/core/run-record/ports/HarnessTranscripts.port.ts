// Reading an attempt's harness transcript files (_plans/cr-retro/run-analysis-service.md, 4.2):
// the paths the harness reported on the session row, a file or a whole folder. Read through the CR
// store (_plans/one-cr-store.md 7.3): the files the store copied when the run ended, never the
// harness's own files once copied. An ended attempt the store has not copied yet (a worker killed
// before the copy, a run from before the store kept them) is copied first, then read.

export interface TranscriptFile {
  // Absolute: the reported path, and the file's place under it.
  path: string;
  // Relative to the path asked for (the file's own name for a file).
  relative: string;
  content: Uint8Array;
}

export type TranscriptRead =
  | { found: true; files: TranscriptFile[]; tooLarge: string[] }
  | { found: false };

// One reported path of one session of an attempt.
export interface TranscriptSource {
  changeRequestId: string;
  activityRecordId: string;
  agentSessionId: string;
  path: string;
}

export interface HarnessTranscripts {
  // A file, or every file under a folder. `tooLarge` names files left out over the size cap.
  read(source: TranscriptSource): Promise<TranscriptRead>;
}
