// A run's harness transcript files copied into the CR store when the run ends
// (_plans/one-cr-store.md 7.3): the executor's seam to the copy (`core/transcripts/copy-transcripts.ts`),
// so the step path names no harness file and no disk. Undefined where none is wired (a spec
// without transcripts): the run's end copies nothing, and the sweep or the first reader copies it.

export interface ITranscriptCopy {
  // Every ended session of the attempt not copied yet. Throws when a copy cannot be written; the
  // caller logs it, the sweep tries again.
  copyAttempt(changeRequestId: string, activityRecordId: string): Promise<void>;
}

let impl: ITranscriptCopy | undefined;

export function registerTranscriptCopy(value: ITranscriptCopy): void {
  impl = value;
}

export function findTranscriptCopy(): ITranscriptCopy | undefined {
  return impl;
}

export function resetTranscriptCopy(): void {
  impl = undefined;
}
