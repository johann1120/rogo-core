// A CR workflow's Temporal history (_plans/cr-retro/run-analysis-service.md, 4.3), read only
// once Temporal describes the run as closed, well inside its 24-hour retention. A CR's workflow
// has one id and a run per generation (_plans/one-redo-always-available.md 1.8): the history read
// is the named generation's run's own, never a later run's.

export type WorkflowHistory =
  | { state: 'closed'; json: Uint8Array }
  // Still running; or, `notStarted`, the generation's run is not there yet (a redo between
  // reserving its generation and starting its run).
  | { state: 'open'; notStarted?: true }
  | { state: 'gone'; reason: string };

// Which run: the generation (`cr_state.generation`, 0 for the first), and its Temporal run id
// when the caller knows it (the event that ended it named it).
export interface HistoryRun {
  generation: number;
  runId?: string | null;
}

export interface WorkflowHistorySource {
  history(changeRequestId: string, run: HistoryRun): Promise<WorkflowHistory>;
}
