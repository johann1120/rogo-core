// Can this system process work? One first-class status, computed from named
// preconditions (`ReadinessCheck.port.ts`) by ONE rule: worst wins.
//
// This is not `/livez` (is the process up) and not `core/invariants` (is one
// change request's evidence correct). It answers "may new work start".

export type SystemStatus = 'operational' | 'degraded' | 'down';

// Where an operator goes to correct a failure. A relative web path, because
// the banner renders it as a link in the shell and nothing else resolves it.
export interface ReadinessFix {
  label: string;
  href: string;
}

// What a check reports. It never fixes anything and never throws — a thrown
// check is caught by the runner and reported as failed.
export interface ReadinessOutcome {
  passed: boolean;
  // What is actually wrong, naming the specific rows or services. Absent when
  // the check passed, unless it lists what it saw either way (`providers`).
  detail?: string;
  fix?: ReadinessFix;
  // The error behind a failure the check caught itself, for the report's log line only: the
  // runner strips it, so it is never served (run-logging 14.2).
  cause?: unknown;
}

// One check's line in the report: its declaration plus what it answered.
export interface ReadinessCheckResult extends Omit<ReadinessOutcome, 'cause'> {
  id: string;
  title: string;
  blocking: boolean;
  latencyMs: number;
}

export interface SystemStatusReport {
  status: SystemStatus;
  version: string;
  uptimeSeconds: number;
  checks: ReadinessCheckResult[];
}

// Worst wins, and this is the only aggregation rule in the process:
//   a failed blocking check → down
//   any other failure       → degraded
//   nothing failed (empty included) → operational
//
// Empty is `operational` on purpose: a process that registered no checks
// (every unit test on the fakes) has nothing saying it cannot work.
export function aggregateSystemStatus(
  checks: readonly Pick<ReadinessCheckResult, 'passed' | 'blocking'>[],
): SystemStatus {
  const failed = checks.filter((c) => !c.passed);
  if (failed.length === 0) return 'operational';
  return failed.some((c) => c.blocking) ? 'down' : 'degraded';
}

// The one place that decides whether new work may start. `degraded` still
// flows — only a blocking failure refuses.
export function refusesNewWork(status: SystemStatus): boolean {
  return status === 'down';
}

// The failed blocking checks, by id — what a refusal quotes. Ids are stable so
// the UI, the logs and the refusal body agree; titles are prose and are not.
export function blockingFailureIds(report: SystemStatusReport): string[] {
  return report.checks.filter((c) => !c.passed && c.blocking).map((c) => c.id);
}
