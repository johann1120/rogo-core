// A record of an unfinished change request, as of now (_plans/cr-retro/run-analysis-service.md,
// 4.4): the Run Recorder's `snapshot`, which analysis asks for when a person, a System or a
// service scopes a question `as: 'now'`. Never a pipeline step (rule.recording-off-the-step-path).

export interface Snapshots {
  snapshot(changeRequestId: string): Promise<{ recordId: string } | null>;
}
