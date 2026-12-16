// Compact facts from one owned Playwright JSON report. Command exit status remains separate:
// discovery, skipped tests and absent reports never establish a browser execution.
export interface BrowserSpecExecution {
  file: string;
  projectId: string;
  project: string;
  executed: number;
  skipped: number;
  notRun: number;
  attempts: { passed: number; failed: number; timedOut: number; interrupted: number };
  unexpected: number;
  flaky: number;
  expectedFailures: number;
  partial: boolean;
}

export interface BrowserOmission {
  file: string;
  projectId: string;
  project: string;
}

export type BrowserReport =
  | {
      status: 'available';
      runId: string;
      startedAt: string;
      durationMs: number;
      specs: BrowserSpecExecution[];
      touchedNotRun: string[];
      touchedNotRunByProject: BrowserOmission[];
      errors: string[];
      matchingAmbiguities: { projectId: string; pattern: string }[];
      uncertainty: string[];
    }
  | { status: 'unavailable'; runId: string; reason: string; omittedReports?: number };

export const BROWSER_EVIDENCE_MAX_BYTES = 64 * 1024;
export const BROWSER_EVIDENCE_HEADING = 'Browser execution evidence:';

interface WithBrowserReport {
  browserReport?: BrowserReport;
}

const quote = (value: string): string => JSON.stringify(value);

function reportLines(report: BrowserReport): string[] {
  if (report.status === 'unavailable')
    return [`Report ${quote(report.runId)} unavailable: ${report.reason}`];
  const executions = report.specs.map((row) => {
    const attempts = Object.entries(row.attempts)
      .filter(([, count]) => count > 0)
      .map(([status, count]) => `${status} ${String(count)}`)
      .join(', ');
    return `- ${quote(row.file)} [${quote(row.project)}]: ${String(row.executed)} executed; ${String(row.notRun)} not run; ${String(row.skipped)} skipped; attempts ${attempts || 'none'}; unexpected ${String(row.unexpected)}, flaky ${String(row.flaky)}, expected failures ${String(row.expectedFailures)}${row.partial ? '; partial' : ''}`;
  });
  return [
    `Reported executions for run ${quote(report.runId)}:`,
    ...executions,
    ...report.errors.map((error) => `- Report error: ${quote(error)}`),
    ...report.uncertainty.map((reason) => `- Uncertainty: ${reason}`),
    ...report.matchingAmbiguities.map(
      (entry) => `- Uncertain pattern kind [${quote(entry.projectId)}]: ${quote(entry.pattern)}`,
    ),
  ];
}

export function formatBrowserReports(checks: readonly WithBrowserReport[]): string {
  const reports = checks.flatMap((check) =>
    check.browserReport === undefined ? [] : [check.browserReport],
  );
  if (reports.length === 0) return '';
  const omissions = reports.flatMap((report) =>
    report.status === 'available'
      ? report.touchedNotRunByProject.map(
          (row) => `- NOT RUN: ${quote(row.file)} [${quote(row.project)}]`,
        )
      : [],
  );
  return [
    BROWSER_EVIDENCE_HEADING,
    ...omissions,
    ...reports.flatMap((report) => reportLines(report)),
  ].join('\n');
}

function retainedBytes(checks: readonly WithBrowserReport[]): number {
  return (
    Buffer.byteLength(
      JSON.stringify(
        checks.flatMap((check) =>
          check.browserReport === undefined ? [] : [{ browserReport: check.browserReport }],
        ),
      ),
      'utf8',
    ) + Buffer.byteLength(formatBrowserReports(checks), 'utf8')
  );
}

// Count both the persisted facts and their duplicated result.md prose, across all commands.
// Overflow is explicitly unavailable rather than a partial list pretending to be complete.
type BoundedCheck<T> = Omit<T, 'browserReport'> & WithBrowserReport;

export function boundBrowserReports<T extends WithBrowserReport>(
  checks: readonly T[],
): BoundedCheck<T>[] {
  if (retainedBytes(checks) <= BROWSER_EVIDENCE_MAX_BYTES) return [...checks];
  const unavailable = checks.map(
    (check): BoundedCheck<T> =>
      check.browserReport === undefined
        ? check
        : {
            ...check,
            browserReport: {
              status: 'unavailable',
              runId: check.browserReport.runId.slice(0, 128),
              reason:
                'Browser evidence exceeded the 64 KiB aggregate budget; executions and omissions are unproven.',
            },
          },
  );
  if (retainedBytes(unavailable) <= BROWSER_EVIDENCE_MAX_BYTES) return unavailable;
  const reports = checks.flatMap((check) =>
    check.browserReport === undefined ? [] : [check.browserReport],
  );
  let retained = false;
  return checks.map((check): BoundedCheck<T> => {
    if (check.browserReport === undefined) return check;
    const { browserReport, ...rest } = check;
    if (retained) return rest;
    retained = true;
    return {
      ...rest,
      browserReport: {
        status: 'unavailable',
        runId: browserReport.runId.slice(0, 128),
        omittedReports: reports.length,
        reason:
          'All browser reports exceeded the aggregate budget; no browser execution evidence is retained.',
      },
    };
  });
}
