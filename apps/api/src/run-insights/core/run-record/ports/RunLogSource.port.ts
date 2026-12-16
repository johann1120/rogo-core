// The warn and error lines about a CR (_plans/cr-retro/run-analysis-service.md, 4.3), from Loki,
// inside its retention. A line is the CR's when it names one of its correlation ids, its id or its
// workflow id (_plans/failure-logging-and-diagnosis.md, 6.1): the Temporal SDK's and server's
// lines carry the CR only in its workflow id, and a CR with no correlation ids still has lines.

export interface RunLogQuery {
  changeRequestId: string;
  // `cr-<changeRequestId>` today, so the CR id already matches it; named for a reader that says so.
  workflowId?: string;
  correlationIds: string[];
  from: Date;
  to: Date;
  // At most this many lines (2000).
  limit: number;
}

export type RunLogs =
  | { available: true; lines: string[]; truncated: boolean }
  | { available: false; reason: string };

export interface RunLogSource {
  // Warn and worse, oldest first; `truncated` when more matched than `limit`, and then every
  // error-and-worse line is kept before the warns (run-logging 1.3).
  warnAndErrorLines(query: RunLogQuery): Promise<RunLogs>;
}
